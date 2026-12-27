TIEN LEN MIEN NAM — FOUR-PLAYER ONLINE GAME

FILES
- index.html: browser game interface
- server.js: authoritative game server (rooms, cards, turns, rules, scoring)
- package.json: required Node.js packages and start command

RUN LOCALLY
1. Install Node.js 18 or newer.
2. Extract this ZIP into a folder.
3. Open a terminal in that folder.
4. Run: npm install
5. Run: npm start
6. Open: http://localhost:3000

JOINING FROM OTHER DEVICES
- Devices on the same Wi-Fi can open http://YOUR-COMPUTER-LAN-IP:3000
- Friends outside your Wi-Fi need the server deployed to a public Node.js host.
- Keep the server running while people play. Rooms are held in server memory and disappear if the server restarts.

CREATE / JOIN
- Enter a player name.
- Create a room with your own password, or leave the password blank to generate one.
- Share the six-character room ID and password.
- Other players enter both values and join.
- Exactly four players are supported. Only the host can start once all four are connected.

GAMEPLAY INCLUDED
- 52-card deck, 13 cards per player; 3-spades starts the first game and must be included.
- Previous winner leads the next game.
- Singles, pairs, triples, four-of-a-kind, runs, consecutive pairs, passing and special cuts.
- Server validates every play and turn. Players only receive their own hand.
- Turn order, pass-round reset, finishing order, instant wins, and game scoring.
- Place points: +2, +1, -1, -2.
- Optional cut payments, leftover-2/burnt penalties, instant wins, two-pair sequences, and 20-second timer are selected by the host when creating the room.
- Session scores are kept between deals while the room remains alive.
- Reconnection is supported while the server process and room remain alive.

IMPORTANT LIMITATIONS
- Room data is in memory; restarting the server deletes rooms and scores.
- This package is a playable online implementation of the original source's listed rules, but it does not include the original CPU opponents, local sound effects, full animation system, or every original presentation detail.
- For public deployment, use HTTPS and a stable hosting service. Do not expose a development server directly to the internet without appropriate hosting/security configuration.
