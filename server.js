'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.static(__dirname));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const rooms = new Map();
const RANKS = ['3','4','5','6','7','8','9','10','J','Q','K','A','2'];
const SUITS = ['♠','♣','♦','♥'];
const rank = c => c >> 2;
const suit = c => c & 3;
const cardName = c => RANKS[rank(c)] + SUITS[suit(c)];
const twoValue = c => rank(c) === 12 ? (suit(c) >= 2 ? 2 : 1) : 0;
const DEFAULT_OPTIONS = { instant: true, chop: true, penalty: true, twoPairs: false, timer: true };
const TURN_MS = 20000;

function classify(ids, opts) {
  const cards = [...ids].sort((a,b) => a-b);
  const n = cards.length;
  if (!n) return null;
  const top = cards[n-1], firstRank = rank(cards[0]);
  if (cards.every(c => rank(c) === firstRank)) {
    return n <= 4 ? { type: ['single','pair','triple','quad'][n-1], len: n, top } : null;
  }
  if (rank(top) === 12) return null; // 2s cannot be part of runs.
  if (n >= 3 && cards.every((c,i) => !i || rank(c) === rank(cards[i-1]) + 1)) {
    return { type: 'seq', len: n, top };
  }
  const minPairs = opts.twoPairs ? 2 : 3;
  if (n % 2 === 0 && n/2 >= minPairs) {
    let valid = true;
    for (let i=0; i<n; i+=2) {
      if (rank(cards[i]) !== rank(cards[i+1]) || (i && rank(cards[i]) !== rank(cards[i-2]) + 1)) valid = false;
    }
    if (valid) return { type: 'dseq', len: n/2, top };
  }
  return null;
}
function beats(a,b) {
  if (a.type === b.type && a.len === b.len) return a.top > b.top;
  const quad = a.type === 'quad';
  const pairs = n => a.type === 'dseq' && a.len >= n;
  if (b.type === 'single' && rank(b.top) === 12) return quad || pairs(3);
  if (b.type === 'pair' && rank(b.top) === 12) return quad || pairs(4);
  if (b.type === 'triple' && rank(b.top) === 12) return pairs(5);
  if (b.type === 'dseq' && b.len === 3) return quad || pairs(4);
  if (b.type === 'quad') return pairs(4);
  if (b.type === 'dseq' && b.len === 4) return pairs(5);
  return false;
}
function instantKind(hand) {
  const counts = Array(13).fill(0);
  hand.forEach(c => counts[rank(c)]++);
  if (counts[12] === 4) return 'four 2s';
  if (counts.slice(0,12).every(n => n > 0)) return 'a dragon (3 to A)';
  if (counts.reduce((sum,n) => sum + (n >> 1), 0) >= 6) return 'six pairs';
  return null;
}
function dealHands() {
  const deck = Array.from({length:52}, (_,i) => i);
  for (let i=51; i>0; i--) {
    const j = Math.floor(Math.random() * (i+1));
    [deck[i],deck[j]] = [deck[j],deck[i]];
  }
  return [0,1,2,3].map(i => deck.slice(i*13, i*13+13).sort((a,b) => a-b));
}
function newGame(room, leader = null) {
  const hands = dealHands();
  const game = {
    hands, turn: 0, currentPlay: null, passed: [false,false,false,false],
    finished: [false,false,false,false], place: [], must: null, over: false,
    instant: null, played: [0,0,0,0], chopNet: [0,0,0,0], base: [0,0,0,0],
    penalty: [0,0,0,0], total: [0,0,0,0], notes: [], message: '',
    turnDeadline: null
  };
  if (room.options.instant) {
    for (let seat=0; seat<4; seat++) {
      const kind = instantKind(hands[seat]);
      if (kind) {
        game.instant = { seat, kind };
        game.over = true;
        game.turn = -1;
        game.place = [seat, ...[0,1,2,3].filter(s => s !== seat)];
        settle(game, room);
        game.message = `${room.players[seat].name} won instantly with ${kind}.`;
        return game;
      }
    }
  }
  if (leader === null || leader === undefined) {
    game.turn = hands.findIndex(h => h.includes(0));
    game.must = 0;
  } else game.turn = leader;
  return game;
}
function settle(g, room) {
  if (g.instant) {
    g.base[g.place[0]] = 6;
    g.place.slice(1).forEach(s => { g.base[s] = -2; });
  } else {
    [2,1,-1,-2].forEach((points,i) => { g.base[g.place[i]] = points; });
    if (room.options.penalty) {
      const last = g.place[3];
      const value = g.hands[last].reduce((sum,c) => sum + twoValue(c), 0);
      if (value) {
        g.penalty[last] -= value;
        g.penalty[g.place[0]] += value;
        g.notes.push(`${value} point${value > 1 ? 's' : ''} for 2s still held by last place`);
      }
      if (!g.played[last]) {
        g.penalty[last] -= 2;
        g.penalty[g.place[0]] += 2;
        g.notes.push('Last place never played a card (burnt): 2 points');
      }
    }
  }
  for (let s=0; s<4; s++) {
    g.total[s] = g.base[s] + g.chopNet[s] + g.penalty[s];
    room.players[s].score += g.total[s];
  }
}
function advance(g, from) {
  for (let step=1; step<=4; step++) {
    const seat = (from + step) % 4;
    if (g.currentPlay && seat === g.currentPlay.by) {
      g.currentPlay = null;
      g.pendingCut = null;
      g.passed.fill(false);
      let leader = seat;
      while (g.finished[leader]) leader = (leader + 1) % 4;
      g.turn = leader;
      return;
    }
    if (!g.finished[seat] && !g.passed[seat]) {
      g.turn = seat;
      return;
    }
  }
}
function checkMove(g, room, seat, ids) {
  if (!g || g.over || g.turn !== seat) return 'It is not your turn.';
  if (!Array.isArray(ids) || !ids.length || ids.some(c => !Number.isInteger(c) || !g.hands[seat].includes(c)) || new Set(ids).size !== ids.length) return 'Select valid cards from your hand.';
  const move = classify(ids, room.options);
  if (!move) return 'That is not a valid combination.';
  if (g.currentPlay) {
    if (!beats(move, g.currentPlay.move)) {
      return move.type === g.currentPlay.move.type && move.len === g.currentPlay.move.len
        ? 'Your combination does not beat the table.'
        : 'Play the same type and length, or use a valid special cut.';
    }
  } else if (g.must !== null && !ids.includes(g.must)) return `The first play must include ${cardName(g.must)}.`;
  return null;
}
function playCards(room, seat, ids) {
  const g = room.game;
  const error = checkMove(g, room, seat, ids);
  if (error) return { error };
  const move = classify(ids, room.options);
  const result = { ok: true, cut: false, amount: 0, move };
  if (g.currentPlay && (move.type !== g.currentPlay.move.type || move.len !== g.currentPlay.move.len)) {
    result.cut = true;
    const previous = g.currentPlay;
    if (room.options.chop) {
      const value = previous.cards.reduce((sum,c) => sum + twoValue(c), 0);
      if (value > 0) {
        g.chopNet[previous.by] -= value;
        g.chopNet[seat] += value;
        g.pendingCut = { from: previous.by, to: seat, amount: value };
        result.amount = value;
      } else if (g.pendingCut) {
        const pending = g.pendingCut;
        g.chopNet[pending.to] -= pending.amount;
        g.chopNet[pending.from] += pending.amount;
        g.chopNet[pending.to] -= pending.amount;
        g.chopNet[seat] += pending.amount;
        g.pendingCut = { from: pending.to, to: seat, amount: pending.amount };
        result.amount = pending.amount;
      }
    }
  }
  g.must = null;
  g.hands[seat] = g.hands[seat].filter(c => !ids.includes(c));
  g.played[seat]++;
  g.currentPlay = { move, cards: [...ids].sort((a,b) => a-b), by: seat };
  if (!g.hands[seat].length) {
    g.finished[seat] = true;
    g.place.push(seat);
    const remaining = [0,1,2,3].filter(s => !g.finished[s]);
    if (remaining.length <= 1) {
      g.place.push(...remaining);
      g.over = true;
      g.turn = -1;
      settle(g, room);
      g.message = 'Final ranking: ' + g.place.map((s,i) => `${i+1}. ${room.players[s].name}`).join(' · ');
      result.over = true;
      return result;
    }
  }
  advance(g, seat);
  return result;
}
function passTurn(room, seat) {
  const g = room.game;
  if (!g || g.over || g.turn !== seat || !g.currentPlay) return { error: 'You cannot pass when the table is clear.' };
  g.passed[seat] = true;
  advance(g, seat);
  return { ok: true };
}
function roomView(room, playerId) {
  return {
    roomId: room.id,
    players: room.players.map(p => ({ id:p.id, name:p.name, isHost:p.id===room.host, connected:!!p.socketId, score:p.score })),
    isHost: playerId === room.host,
    status: room.status,
    options: room.options
  };
}
function publicGame(room, playerId) {
  const mySeat = room.players.findIndex(p => p.id === playerId);
  const g = room.game;
  if (!g || mySeat < 0) return null;
  return {
    roomId: room.id, isHost: playerId === room.host,
    players: room.players.map((p,i) => ({ id:p.id, name:p.name, score:p.score, cardCount:g.hands[i].length, place:g.place.indexOf(i)>=0 ? g.place.indexOf(i)+1 : null, passed:g.passed[i], finished:g.finished[i] })),
    turn: g.turn, mySeat, hand: g.hands[mySeat],
    currentPlay: g.currentPlay ? { cards:g.currentPlay.cards, by:g.currentPlay.by, type:g.currentPlay.move.type, len:g.currentPlay.move.len } : null,
    over: g.over, instant:g.instant, message:g.message,
    place:g.place, scores:{ base:g.base, cuts:g.chopNet, penalty:g.penalty, total:g.total },
    notes:g.notes, turnDeadline:g.turnDeadline, must:g.must
  };
}
function emitRoom(room) {
  for (const p of room.players) if (p.socketId) io.to(p.socketId).emit('roomState', roomView(room,p.id));
}
function broadcastGame(room, event='gameState') {
  for (const p of room.players) if (p.socketId) io.to(p.socketId).emit(event, publicGame(room,p.id));
}
function clearTurnTimer(room) {
  if (room.turnTimer) clearTimeout(room.turnTimer);
  room.turnTimer = null;
  if (room.game) room.game.turnDeadline = null;
}
function scheduleTurn(room) {
  clearTurnTimer(room);
  const g = room.game;
  if (!g || g.over || g.turn < 0) return;
  if (!room.options.timer) { broadcastGame(room); return; }
  g.turnDeadline = Date.now() + TURN_MS;
  room.turnTimer = setTimeout(() => {
    const seat = g.turn;
    if (!room.game || room.game !== g || g.over || g.turn !== seat) return;
    if (g.currentPlay) {
      passTurn(room, seat);
      g.message = `${room.players[seat].name} timed out and passed.`;
    } else {
      const card = g.must !== null ? g.must : g.hands[seat][0];
      const result = playCards(room, seat, [card]);
      g.message = result.error ? `${room.players[seat].name} timed out.` : `${room.players[seat].name} timed out and played ${cardName(card)}.`;
    }
    if (!g.over) scheduleTurn(room); else { room.status='finished'; clearTurnTimer(room); broadcastGame(room,'gameOver'); }
  }, TURN_MS);
}
function beginGame(room, leader=null) {
  clearTurnTimer(room);
  room.game = newGame(room, leader);
  room.status = room.game.over ? 'finished' : 'playing';
  if (room.game.over) broadcastGame(room,'gameOver');
  else { scheduleTurn(room); broadcastGame(room,'gameStarted'); }
}
function emitFailure(socket, message) { socket.emit('errorMessage', message); }
function safeName(value) { return String(value || '').trim().slice(0,14); }
function randomId(length=6) { return Math.random().toString(36).slice(2,2+length).toUpperCase().padEnd(length,'X'); }

function allCombos(hand, opts) {
  const byRank=Array.from({length:13},()=>[]);
  [...hand].sort((a,b)=>a-b).forEach(c=>byRank[rank(c)].push(c));
  const out=[], add=cards=>{const move=classify(cards,opts);if(move)out.push({cards,move});};
  for(let r=0;r<13;r++){const group=byRank[r];group.forEach(c=>add([c]));for(let i=0;i<group.length;i++)for(let j=i+1;j<group.length;j++){add([group[i],group[j]]);for(let k=j+1;k<group.length;k++)add([group[i],group[j],group[k]]);}if(group.length===4)add(group.slice());}
  for(let start=0;start<11;start++){const base=[];for(let end=start;end<12&&byRank[end].length;end++){if(end-start>=2)byRank[end].forEach(c=>add([...base,c]));base.push(byRank[end][0]);}}
  const minPairs=opts.twoPairs?2:3;
  for(let start=0;start<11;start++){const base=[];for(let end=start;end<12&&byRank[end].length>=2;end++){const group=byRank[end];if(end-start+1>=minPairs){add([...base,group[0],group[1]]);if(group.length>2)add([...base,group[group.length-2],group[group.length-1]]);}base.push(group[0],group[1]);}}
  return out;
}
function chooseHint(room, seat) {
  const g=room.game, hand=g.hands[seat], combos=allCombos(hand,room.options);
  if(!g.currentPlay){let options=g.must!==null?combos.filter(x=>x.cards.includes(g.must)):combos;const whole=options.find(x=>x.cards.length===hand.length);if(whole)return whole.cards;const low=g.must!==null?g.must:hand[0];let candidates=options.filter(x=>x.cards.includes(low)&&x.move.type!=='quad');if(!candidates.length)candidates=options;candidates.sort((a,b)=>b.cards.length-a.cards.length||a.move.top-b.move.top);return candidates[0]?.cards||[low];}
  const current=g.currentPlay.move, can=combos.filter(x=>beats(x.move,current));if(!can.length)return null;const same=can.filter(x=>x.move.type===current.type&&x.move.len===current.len).sort((a,b)=>a.move.top-b.move.top);if(same.length)return same[0].cards;can.sort((a,b)=>a.cards.length-b.cards.length||a.move.top-b.move.top);return can[0].cards;
}

io.on('connection', socket => {
  socket.on('createRoom', ({name,password,options}={}) => {
    name = safeName(name);
    if (!name) return emitFailure(socket,'Enter your name first.');
    let id; do { id=randomId(); } while (rooms.has(id));
    const playerId = randomId(20) + socket.id.slice(-4);
    const roomPassword = String(password || '').trim() || randomId(8);
    const roomOptions = { ...DEFAULT_OPTIONS };
    if (options && typeof options === 'object') {
      for (const key of Object.keys(roomOptions)) if (typeof options[key] === 'boolean') roomOptions[key] = options[key];
    }
    const room = { id, password:roomPassword, host:playerId, players:[{id:playerId,name,socketId:socket.id,score:0}], status:'waiting', game:null, options:roomOptions, turnTimer:null };
    rooms.set(id,room);
    socket.join(id); socket.data.player={roomId:id,playerId};
    socket.emit('roomCreated',{roomId:id,playerId,password:roomPassword});
    emitRoom(room);
  });

  socket.on('joinRoom', ({name,roomId,password}={}) => {
    name = safeName(name); roomId=String(roomId||'').trim().toUpperCase();
    const room=rooms.get(roomId);
    if (!room) return emitFailure(socket,'Room not found. Check the room ID.');
    if (room.status!=='waiting') return emitFailure(socket,'This game has already started.');
    if (room.password !== String(password||'').trim()) return emitFailure(socket,'Incorrect room password.');
    if (room.players.length>=4) return emitFailure(socket,'This room already has four players.');
    if (!name) return emitFailure(socket,'Enter your name first.');
    const playerId=randomId(20)+socket.id.slice(-4);
    room.players.push({id:playerId,name,socketId:socket.id,score:0});
    socket.join(room.id); socket.data.player={roomId:room.id,playerId};
    socket.emit('joinedRoom',{roomId:room.id,playerId}); emitRoom(room);
  });

  socket.on('resumeRoom', ({roomId,playerId}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase());
    if (!room) return emitFailure(socket,'Your previous room no longer exists. Create or join another room.');
    const player=room.players.find(p=>p.id===playerId);
    if (!player) return emitFailure(socket,'Could not restore your player seat.');
    if (player.socketId && player.socketId!==socket.id) {
      const old=io.sockets.sockets.get(player.socketId);
      if (old) old.disconnect(true);
    }
    player.socketId=socket.id;
    socket.join(room.id); socket.data.player={roomId:room.id,playerId};
    socket.emit('roomResumed',{room:roomView(room,playerId),game:room.game?publicGame(room,playerId):null});
    emitRoom(room);
    if (room.game) broadcastGame(room);
  });

  socket.on('startGame', ({roomId}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase());
    if (!room) return emitFailure(socket,'Room not found.');
    if (room.host!==socket.data.player?.playerId) return emitFailure(socket,'Only the host can start the game.');
    if (room.status!=='waiting') return emitFailure(socket,'The game has already started.');
    if (room.players.length!==4 || room.players.some(p=>!p.socketId)) return emitFailure(socket,'All four players must be connected before starting.');
    room.players.forEach(p=>p.score=0);
    beginGame(room,null);
    emitRoom(room);
  });

  socket.on('playCards', ({roomId,cards}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase()), player=room?.players.find(p=>p.socketId===socket.id), g=room?.game;
    if (!room || !g || g.over || room.status!=='playing') return emitFailure(socket,'There is no active game.');
    if (!player) return emitFailure(socket,'Your player seat is not connected to this room.');
    const seat=room.players.indexOf(player);
    const result=playCards(room,seat,cards);
    if (result.error) return emitFailure(socket,result.error);
    g.message = result.cut ? `${player.name} made a special cut${result.amount ? ` (${result.amount} point${result.amount>1?'s':''})` : ''}.` : `${player.name} played ${result.move.type}.`;
    if (g.over) { room.status='finished'; clearTurnTimer(room); broadcastGame(room,'gameOver'); }
    else { scheduleTurn(room); broadcastGame(room); }
  });

  socket.on('passTurn', ({roomId}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase()), player=room?.players.find(p=>p.socketId===socket.id), g=room?.game;
    if (!room || !g || g.over || room.status!=='playing') return emitFailure(socket,'There is no active game.');
    if (!player) return emitFailure(socket,'Your player seat is not connected to this room.');
    const seat=room.players.indexOf(player), result=passTurn(room,seat);
    if (result.error) return emitFailure(socket,result.error);
    g.message=`${player.name} passed.`;
    scheduleTurn(room); broadcastGame(room);
  });

  socket.on('requestHint', ({roomId}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase()), player=room?.players.find(p=>p.socketId===socket.id);
    if(!room?.game||room.game.over||!player)return emitFailure(socket,'No active turn.');
    const seat=room.players.indexOf(player);
    if(room.game.turn!==seat)return emitFailure(socket,'Wait for your turn before requesting a hint.');
    socket.emit('hintResult',{cards:chooseHint(room,seat)});
  });

  socket.on('nextGame', ({roomId}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase());
    if (!room || room.status!=='finished' || !room.game?.over) return emitFailure(socket,'The current game is not finished.');
    if (room.host!==socket.data.player?.playerId) return emitFailure(socket,'Only the host can deal the next game.');
    if (room.players.some(p=>!p.socketId)) return emitFailure(socket,'All four players must reconnect before the next game.');
    const previousWinner=room.game.place[0];
    beginGame(room,previousWinner);
    emitRoom(room);
  });

  socket.on('leaveRoom', ({roomId}={}) => {
    const room=rooms.get(String(roomId||'').toUpperCase());
    if (!room) return;
    if (room.status==='playing') return emitFailure(socket,'Finish the current game before leaving. You can close the page and reconnect later.');
    const playerId=socket.data.player?.playerId;
    const index=room.players.findIndex(p=>p.id===playerId && p.socketId===socket.id);
    if (index>=0) room.players.splice(index,1);
    socket.leave(room.id); socket.data.player=null;
    if (!room.players.length) { clearTurnTimer(room); rooms.delete(room.id); }
    else {
      if (room.host===playerId) room.host=room.players.find(p=>p.socketId)?.id || room.players[0].id;
      if (room.status==='finished') { room.status='waiting'; room.game=null; }
      emitRoom(room);
    }
  });

  socket.on('disconnect', () => {
    const data=socket.data.player; if (!data) return;
    const room=rooms.get(data.roomId); if (!room) return;
    const player=room.players.find(p=>p.id===data.playerId);
    if (player && player.socketId===socket.id) player.socketId=null;
    if (player && room.host===player.id) { const replacement=room.players.find(p=>p.id!==player.id&&p.socketId); if(replacement) room.host=replacement.id; }
    emitRoom(room);
  });
});

const PORT=process.env.PORT || 3000;
server.listen(PORT,()=>console.log(`Tiến Lên online server listening on port ${PORT}`));
