# daily-bot

Writes JSDecloak's daily puzzle. It runs once a day on a Mac at home, asks Claude for a puzzle, tests it, and commits it to `public/daily`, which redeploys the site. It stays four days ahead, so a missed night doesn't matter.

## Set up

1. **Push the site first.** The bot adds to `public/daily/index.json`, so that file has to be on `main`.
2. **Copy the bot to the Mac**, from this folder: `npm run deploy` (uses the ssh host `chat`; `npm run deploy -- other-host` for another).
3. **Make a GitHub token** that can only write to this repo: [open the form](https://github.com/settings/personal-access-tokens/new?name=jsdecloak-daily-bot&description=Publishes+the+daily+puzzle+to+JSDecloak&target_name=RAZKOM&expires_in=366&contents=write), choose **Only select repositories**, pick **JSDecloak**, and leave the permissions as they are.
4. **Make a Claude API key** at [platform.claude.com/keys/api-keys](https://platform.claude.com/keys/api-keys). Give it its own workspace with a monthly spend limit, and scope the key to that workspace.
5. **Turn it on**, in a terminal of your own: `ssh -t chat JSDecloakDaily/setup.sh`. It asks for both keys, tests them, and schedules the job for 6:10 every morning.
6. **Get messages on your phone** (optional). On the Mac, make `~/JSDecloakDaily/telegram.env` with the `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` of a Telegram bot of yours, or link to a file that has them. Then run `./setup.sh telegram`. It tells you about every deploy of the site, whoever pushed it, and when the bot can't write a puzzle. Only trouble makes a sound.

## Look after it

| | On the Mac, in `~/JSDecloakDaily` |
|---|---|
| What happened | `tail logs/bot.log`, and `logs/deploys.log` for the messages about deploys |
| Run it now | `launchctl kickstart gui/$UID/com.jsdecloak.daily` |
| Test the keys (free) | `node --env-file=secrets.env bot.mjs check` |
| See a puzzle without publishing it | `node --env-file=secrets.env bot.mjs --dry-run` |
| Answers | `archive/`, never in the log or the repo |
| Replace a key | `./setup.sh` |
| Turn it off | `launchctl bootout gui/$UID/com.jsdecloak.daily && rm ~/Library/LaunchAgents/com.jsdecloak.daily.plist` |
| Turn off the messages about deploys | the same with `com.jsdecloak.deploys` |

The bot commits to `main`, so pull before you push. To take a puzzle down, delete its row from `public/daily/index.json`. If it was the newest one, the bot writes a replacement on its next run.

A run makes at most 6 calls to Claude and publishes at most 3 puzzles. The log ends with what the run cost. To change the model or how hard it thinks, add `DAILY_MODEL` or `DAILY_EFFORT` to `secrets.env`.

## How a puzzle is made

1. `lib/brief.mjs` picks a mechanism and a setting that haven't been used lately. Weekdays start easy and weekends are hard. Add your own ideas to the lists there.
2. Claude writes the script, an `encode(key)` that computes its constants, and a `solve(data)` that gets the key back from them.
3. `lib/forge.mjs` tests the draft. Anything that fails goes back to Claude with the reasons.
   - The script may only compute: no network, page, timers, or way to run text as code.
   - The key works, and thousands of near misses don't.
   - `solve` finds the key, so a player can too.
   - The key doesn't appear in the script, the hints, or the deobfuscated result.
   - After obfuscation, the site's own Webcrack settings can still read it.
4. The write-up is encrypted with the key. The site has no copy of the answer: a guess is right when it decrypts.
5. `lib/github.mjs` publishes it as one commit.

Step 3 runs generated code, so it happens in a separate process with no network, no keys, and no files beyond this folder's code (`lib/jail.mjs`).

`npm test` checks all of this against stand-ins for both APIs, without keys and without spending anything.
