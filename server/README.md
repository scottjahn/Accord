# Accord multiplayer server

One container that serves the game and holds online games. Players open its address in a browser and pick
**Play online**. Single player is unchanged and still works from the static site.

## How a game goes

- One player makes a game, picks a power, and sends the **invite link** (or the six-character code) to the others.
- Each joins and picks a power; every power can have a player. When everyone expected is in, the host ticks which of
  the powers left over the computer should play (the rest are left out of the game) and starts it.
- Everyone plans their turn at the same time and presses **End turn**. When all have, the turn is played and each
  player is sent only what their empire can see.
- **Keep going** ends up to 10 turns automatically, stopping as soon as something needs that player.
- **Notify me** turns on browser notifications for "your move". On an iPhone or iPad, add the game to the home screen
  first and open it from there.
- Battles are resolved automatically; the turn report has the shot-by-shot account.

There are no accounts. Each browser holds a private key to its seat; the lobby shows a **private link** for carrying
on from another device. Anyone who has that link can play that empire, and if it and the browser's storage are both
lost, the seat cannot be recovered.

## Run it behind Caddy

`.github/workflows/server-image.yml` publishes `ghcr.io/<owner>/accord:latest` on every push to `main`. The first time,
the package is private: make it public on GitHub, or `docker login ghcr.io` on the host with a token that has
`read:packages`.

Add a service to the compose file that runs Caddy:

```yaml
services:
  accord:
    image: ghcr.io/<owner>/accord:latest
    container_name: accord
    restart: unless-stopped
    environment:
      - CREATE_KEY=choose-something
      - PUSH_SUBJECT=mailto:you@example.com
    volumes:
      - accord-data:/data

volumes:
  accord-data:
```

and to the Caddyfile:

```caddy
accord.example.com {
    reverse_proxy accord:8080
}
```

Then:

```sh
docker compose pull accord && docker compose up -d accord
```

The address needs a certificate browsers trust: notifications and installing to a home screen work only over https.
The server also needs to be able to reach the internet, to send notifications.

## Updating

Pull and restart as above. Games are saved to the volume after every change, so they carry on; open pages are told to
reload. Back up the volume to keep games safe: it holds `matches/` and `vapid.json` (the notification keys; replacing
it means everyone has to press **Notify me** again).

## Settings

| Variable | Default | |
|---|---|---|
| `PORT` | 8080 | |
| `DATA_DIR` | `/data` in the image | Where games and keys are kept |
| `CREATE_KEY` | none | If set, making a game takes this key. Set it on a public address. |
| `MAX_GAMES` | 20 | Games kept. To remove one, stop the server and delete its file in `matches/`. |
| `PUSH_SUBJECT` | `mailto:accord@example.com` | A contact address given to push services |

## Without Docker

```sh
npm install
npm run build
npm run build:server
npm run serve
```

For development, run `npm run server` beside `npm run dev`.
