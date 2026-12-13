# Five Texts user service

The unit expects Node 24.12 or later on its PATH and the checkout at
`~/.local/share/five-texts/app`. Keep the environment file outside the checkout
at `~/.config/five-texts/runtime.env` with mode 600. Create the parent directory for
the SQLite database before starting the service.

| Environment variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `HOST` | `127.0.0.1` for a local reverse proxy |
| `PORT` | `3917` or the port configured in the reverse proxy |
| `STORE_PATH` | Absolute path to the persistent SQLite database |
| `ANTHROPIC_API_KEY` | Anthropic API credential |
| `OPENAI_API_KEY` | OpenAI API credential |
| `DUEL_DAILY_KEY` | Persistent secret for the daily draw |
| `DUEL_WEB_SESSION_KEY` | Persistent secret for signing web sessions |
| `DUEL_PUBLIC_URL` | Full public URL used in shared scores |
| `DUEL_DAILY_CAP` | `10` practice rounds per player per day |
| `LINQ_NUMBER` | Linq line in E.164 format |
| `LINQ_API_TOKEN` | Linq API credential for outbound replies |
| `LINQ_WEBHOOK_SECRET` | Linq webhook signing secret |
| `LINQ_SEND_ENABLED` | `true` for outbound replies or `false` for local checks |
| `REORDER_MS` | `150` webhook reorder window in milliseconds |

The unit sets PATH. Leave the optional `BRAIN_MODULE` unset to use the daily keeper.

The optional `DUEL_NAME` overrides the page title. Its default is Five Texts.

Five Texts replies in English by text and on the web. Text START to play the daily
round. The web page offers practice rounds.
