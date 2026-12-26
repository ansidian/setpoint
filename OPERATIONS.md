# Running Setpoint

The image, its settings, its data and its command line. Host details (hostnames, Nginx, backups,
deployment steps) live in the private ops workspace, not here.

## The image

One container runs one Node process. It serves the API, the live stream and the built web app from
one origin, and runs the sync engine beside them. The `Dockerfile` builds the web app in a first
stage and keeps only production dependencies in the second. Build it from a commit:

```sh
git archive --format=tar HEAD | docker build -t setpoint:$(git rev-parse --short HEAD) -
```

The process runs as `node` (uid 1000). It stops on SIGTERM, and `GET /health` answers Docker's
healthcheck.

## The data volume

`SETPOINT_DATA_DIR` (`/data` in the image) holds `setpoint.sqlite` and its WAL files. Mount it as a
volume writable by uid 1000. Migrations run at every start, inside a transaction, with SQLite's temporary files in this directory (`SQLITE_TMPDIR` moves them), so a large one needs about the database's size free here, and one that moves the emails' bodies about two and a half times it. A start that ran a migration empties the write-ahead log before the server listens. Migrations only go forward, and an earlier image can't read a database a later one migrated: back up before starting a new image, and restore that backup to go back. Back up the whole
directory. The encryption key must not live in it, so a backup alone can't open the credentials.
Beside the database, `news-images/` keeps News's image copies and `draft-files/` the files attached
to unsent drafts (up to 25 MB a draft; each goes when its draft is sent, or 10 minutes after it's
discarded, and a start sweeps any left over).

## Settings

All come from the environment. The image sets `NODE_ENV=production`, `SETPOINT_DATA_DIR=/data`,
`SETPOINT_WEB_DIR` and `SETPOINT_PORT=7430`.

| Variable | Meaning |
| --- | --- |
| `SETPOINT_KEY_FILE` or `SETPOINT_KEY` | The 256-bit key that seals credentials (64 hex characters or base64), as a file path or a value. Production refuses to start without one. |
| `SETPOINT_PUBLIC_URL` | Setpoint's own https origin. It makes the session cookie Secure, it is the passkeys' relying party (its hostname), and it is the base of OAuth callbacks, Calendar watch channels and notifications' links. Web Push needs it, so without it no notification is sent. |
| `SETPOINT_WEBHOOK_ORIGIN` | Optional: the public https origin Google Calendar's watch channels post to, when the pages live on a private name (for example `https://hooks.example.com:8443`). Unset, channels use `SETPOINT_PUBLIC_URL` when that's https. A change re-registers the channels within one Calendar sync. |
| `SETPOINT_HOST` | The address to listen on. The default is `127.0.0.1`, which suits host networking. Use `0.0.0.0` when the host publishes the port, and publish it on the host's loopback only. |
| `SETPOINT_PORT` | The port to listen on (7430). |
| `SETPOINT_TZ` | The owner's time zone for local days (default `America/Los_Angeles`). |
| `SETPOINT_GOOGLE_CLIENT_ID`, `SETPOINT_GOOGLE_CLIENT_SECRET` | The Google OAuth client for Connect Gmail and Calendar, set both or neither. Its callback is `/api/ea/accounts/gmail/callback`. |
| `SETPOINT_GMAIL_PUBSUB_TOPIC`, `SETPOINT_GMAIL_PUBSUB_SUBSCRIPTION`, `SETPOINT_GOOGLE_SERVICE_ACCOUNT_FILE` | Gmail push: the topic Gmail's watch publishes to, Setpoint's own pull subscription on it, and the service account key that pulls. Set all three or none. Without them, Gmail is polled every 2 minutes. |
| `SETPOINT_TODOIST_CLIENT_ID`, `SETPOINT_TODOIST_CLIENT_SECRET` | Todoist's OAuth app, set both or neither. Its callback is `/api/ea/accounts/todoist/callback`. Its webhook goes to `POST /api/todoist/webhook`, signed with this secret; a delivery only queues a Todoist sync, and polling every 5 minutes covers a webhook Todoist turned off. |
| `SETPOINT_WEB_DIR`, `SETPOINT_DATA_DIR` | Where the built web app and the data live (both set by the image). |

`SETPOINT_CLOCK` and `SETPOINT_DEV_AI_URL` are for development only, and production refuses them.
AI keys, the Maps key, notifications and Home aren't environment settings: they are set in Settings.

Two ways to run it behind the host's reverse proxy:

- **Host networking:** leave `SETPOINT_HOST` unset, and choose a `SETPOINT_PORT` that's free on the
  host.
- **A published port:** set `SETPOINT_HOST=0.0.0.0` and publish `127.0.0.1:<port>:7430`.

Either way, the proxy must let request bodies of about 26 MB through (`client_max_body_size 26m`
in Nginx): a file attached to a draft is uploaded whole, up to 25 MB.

## The command line

Run it in the container (`docker exec <container> npm run cli -- <command>`, or
`node server/src/cli.ts <command>`), or in a one-off container with the same volume and settings.

| Command | What it does |
| --- | --- |
| `setup-token` | Prints a one-time token for the first claim, valid for an hour. |
| `status` | Shows whether Setpoint is claimed, and each source's health. |
| `ha-token` / `ha-token --revoke` | Issues, replacing any earlier one, or revokes Home Assistant's bearer token for `GET /api/status/ha` and `POST /api/presence`. |
| `triage-history` | Starts or resumes the one-time model pass over backfilled mail, once an AI key is set. Production starts it by itself once the backfills are done; a dev run never does. |
| `search-terms` / `search-terms --apply` | Shows how much mail has search terms from the current prompt, or gives the go-ahead for the server to read the mail that's behind it, newest first: mail from before terms, and after a prompt change everything the older prompt read. New mail needs neither. It costs about $0.12 per 1,000 emails, in the AI usage ledger as Search terms. Safe to run again, and while the server runs. |
| `jobs-reread` / `jobs-reread --apply` | Lists what Jobs would read again now that it reads an email's HTML, or does it: fills blank applications from their confirmations, then forgets the ignored emails that read differently and the ignored rejections so a history pass reads them. Safe to run again, and while the server runs. |
| `jobs-repair-facts` / `jobs-repair-facts --apply` | Lists the saved JDs with a salary or location that was cut, or reads them again with Haiku from their saved text, no web lookup, on the ledger as Jobs's reading JDs: only the field that was cut changes, only to a value it found, and the JD's text never does. Safe to run again, and while the server runs. |
| `jobs-repair-postings` / `jobs-repair-postings --apply` | Lists the JDs the email's link saved that are an application's own page, such as a tracker's page of the applicant's details, by application, company and title only, never the saved text, or takes each away as Not this posting does, its link turned down for good, and starts a new lookup, which the server runs. A JD the user picked, or found another way, is left alone. Safe to run again, and while the server runs. |
| `codes` / `codes --apply` | Lists sorted emails whose verification code would change if read again with the current detector, and the emails triage typed as code emails that have no code (likely misses), or writes those changes. Safe to run while the server runs. |
| `bodies` / `bodies --apply` | Lists the emails whose text was cut when links still counted toward its 20,000 characters: each one's lane, whether its text can be rebuilt, and whether it would be sorted again. Applied, it rebuilds the text from the stored HTML at no cost, then has those in FYI · Other sorted again: backfilled mail at once by the rules, the rest by the server's models, which costs what new mail does and needs an AI key. Until the server gets to them they wait in Unsorted. Done, pins, snoozes and read state stay, and no rule marks them read or trashes them. An email whose HTML wasn't kept (over 2 MB), or says much less than its text, is left alone. Safe to run again, and while the server runs. |
