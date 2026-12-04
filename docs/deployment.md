# Deploying riftbot-sg

riftbot-sg runs in Docker on any always-on Linux machine. It makes only outgoing connections (it polls Telegram), so you don't open any ports. This guide covers setting up the bot with BotFather, then three kinds of host, then running it day to day.

Contents: [Before you start](#before-you-start) · [Raspberry Pi 5](#raspberry-pi-5) · [AWS EC2](#aws-ec2) · [Other VPS](#other-vps) · [Day-2 operations](#day-2-operations) · [Troubleshooting](#troubleshooting)

## Before you start

You need four things. Only the first two are required.

1. **A bot from @BotFather.** In Telegram, open [@BotFather](https://t.me/BotFather) and send:

   ```
   /newbot
   ```

   Pick a display name and a username ending in `bot`. BotFather replies with a **token**. Keep it secret: anyone with it can control your bot.

2. **Your Telegram user ID.** Message [@userinfobot](https://t.me/userinfobot); it replies with a number. That number is `ADMIN_TELEGRAM_ID`.

3. *(Optional)* **An Anthropic API key** from [console.anthropic.com](https://console.anthropic.com). Without one, the bot works fully with buttons and the assistant is off.

4. *(Optional)* **A healthchecks.io check.** Create a check with a period of 30 minutes and a grace of 30 minutes, and copy its ping URL. The bot pings it after every successful data refresh, so you are emailed if the bot or the machine stops.

### Polish the bot in BotFather

None of this is required, but it makes the bot look right. Send each command to @BotFather, choose your bot when asked, then send the text shown.

```
/setdescription
```

```
Unofficial fan-made Riftbound event finder for Singapore. Find tournaments at local stores, get alerts when spots open, and reminders before you play.
```

```
/setabouttext
```

```
Unofficial Riftbound event finder for Singapore. Invite-only. Not affiliated with Riot Games.
```

```
/setcommands
```

```
find - Find events
calendar - Event calendar
myevents - My registered events
stores - Browse stores
watches - My watches
settings - Settings
help - Help
```

For the pictures, send the command, choose your bot, then upload the image as a photo:

```
/setuserpic
```

Upload `assets/branding/avatar-512.png`.

```
/setdescriptionpic
```

Upload `assets/branding/description-640x360.png`.

If you want to make your own artwork, `assets/branding/PROMPT.md` holds a ready-made brief for an image generator. Use only original art, with no Riot or Riftbound logos.

## Raspberry Pi 5

The Pi is the main target. It handles the bot easily.

**Hardware and OS**

- Use a Raspberry Pi 5 with the official 27 W power supply. An under-powered supply causes random SD-card corruption.
- Use an SSD (USB or the M.2 HAT) or a good A2-rated SD card. The database is written to often, and cheap cards wear out.
- Flash **Raspberry Pi OS Lite (64-bit)** with Raspberry Pi Imager. In its settings, set a hostname, a user and password, enable SSH, and add your Wi-Fi if you aren't using Ethernet.
- 64-bit matters: the Docker image is built for arm64.

**Optional: Tailscale for remote access.** It lets you reach the Pi by name from anywhere without opening ports. On the Pi:

```bash
curl -fsSL https://tailscale.com/install.sh | sh
```

```bash
sudo tailscale up
```

Then the Pi is reachable as, for example, `pi@raspberrypi`.

**Deploy, option A: on the Pi itself** (over SSH or with a keyboard):

```bash
sudo apt-get update && sudo apt-get install -y git
```

```bash
git clone https://github.com/thedaryltan/riftbot-sg.git
```

```bash
cd riftbot-sg && ./scripts/setup.sh
```

**Deploy, option B: from your laptop**, which installs git and clones for you:

```bash
./scripts/deploy-remote.sh pi@raspberrypi
```

The script asks for your token, admin ID and optional keys, installs Docker if needed (it asks first), builds the image, and waits until the bot is healthy. The first build on a Pi takes a few minutes. It ends with a link to your bot. Open it and send `/start`.

If the script adds you to the `docker` group, log out and back in once so you can run `docker` without `sudo`. The scripts work either way.

## AWS EC2

- **Instance:** `t4g.micro` or `t4g.small` (arm64, Graviton) is the cheapest good fit. `t3.micro` (x86) also works. The bot needs very little memory; the image build is the heavy part, so choose `small` if the build runs out of memory on `micro`.
- **AMI:** Ubuntu 24.04 LTS or Amazon Linux 2023, matching the instance's architecture (arm64 for `t4g`).
- **Storage:** the default 8 GB gp3 EBS volume is enough. Keep the data on the EBS volume (the default) and don't delete the volume when you terminate the instance if you want to keep the database. Snapshots of the volume are a good extra backup.
- **Security group:** allow **inbound SSH (port 22) only**, ideally from your own IP. No web ports are needed. Outbound traffic must stay open.
- **Key pair:** create one when launching and download the `.pem` file.

```bash
chmod 600 ~/.ssh/my-key.pem
```

Deploy from your laptop. The default user is `ubuntu` on Ubuntu and `ec2-user` on Amazon Linux:

```bash
./scripts/deploy-remote.sh -i ~/.ssh/my-key.pem ubuntu@ec2-1-2-3-4.ap-southeast-1.compute.amazonaws.com
```

Give the instance an Elastic IP if you want its address to survive stops and starts.

## Other VPS

DigitalOcean, Hetzner, Lightsail and similar work the same way as EC2, without the AWS steps:

1. Create a small Ubuntu 24.04 or Debian server (1 GB of memory is plenty; arm64 or x86).
2. Add your SSH key and allow inbound SSH only.
3. Deploy from your laptop:

```bash
./scripts/deploy-remote.sh root@203.0.113.10
```

Using a normal user with `sudo` is better than `root` if your provider offers it.

To deploy from a private fork, pass `--repo https://github.com/you/riftbot-sg.git`, and use `--branch <name>` to deploy a branch other than the default.

## Day-2 operations

All of these run on the host, from the `riftbot-sg` folder (over SSH).

**Update to the latest version**

```bash
./scripts/update.sh
```

**Follow the logs** (Ctrl+C to stop)

```bash
./scripts/logs.sh
```

**Check the container's health**

```bash
docker compose ps
```

**Back up now.** The bot also makes a backup every night at about 04:00 Singapore time and keeps the newest 7. Backups are in `data/backups/` as `riftbot-YYYYMMDD.db`.

```bash
./scripts/backup-now.sh
```

**Restore a backup.** Stop the bot, put the file in place, start it again. Replace the date with the backup you want:

```bash
docker compose down
```

```bash
sudo rm -f data/riftbot.db-wal data/riftbot.db-shm
```

```bash
sudo cp data/backups/riftbot-20261202.db data/riftbot.db
```

```bash
docker compose up -d
```

**Rotate the bot token or an API key.** If a token leaked, send this to @BotFather to get a new one:

```
/revoke
```

Then re-run the setup and paste the new value; everything else keeps its current value (press Enter):

```bash
./scripts/setup.sh
```

**Change the AI model or daily limit.** Re-run the setup and change `AI_MODEL` or `AI_DAILY_LIMIT`:

```bash
./scripts/setup.sh
```

Other settings (intervals, `AI_EFFORT`, `LOG_LEVEL`) are in `.env`; edit the file, then apply it:

```bash
docker compose up -d
```

**Move to a new host.** Two bots polling with one token fight each other (Telegram answers `409 Conflict`), so stop the old one first. On the old host:

```bash
docker compose down
```

From your laptop, deploy to the new host with your real token and other values. Setup checks the token with Telegram, so made-up values are rejected:

```bash
./scripts/deploy-remote.sh pi@new-host
```

The bot starts on the new host with an empty database. Stop it there, so the old data can be put in place:

```bash
docker compose down
```

Now move `.env` and `data/` from the old host to `~/riftbot-sg` on the new one. The files in `data/` are owned by user ID 1000, so use `sudo` to read them. The archive holds your secrets, so delete it on both hosts when you're done.

On the old host, pack them (the owner change lets your normal user copy the archive):

```bash
sudo tar -czf riftbot-data.tgz .env data
```

```bash
sudo chown "$USER" riftbot-data.tgz
```

Still on the old host, send the archive to the new one. This needs SSH access from the old host to the new host; if you don't have that, copy the file via your laptop instead (download it, then upload it):

```bash
scp riftbot-data.tgz pi@new-host:riftbot-sg/
```

```bash
rm riftbot-data.tgz
```

On the new host, go to the project folder:

```bash
cd ~/riftbot-sg
```

Remove the empty database the first run created, including its leftover WAL files, so nothing stale is replayed onto the restored data:

```bash
sudo rm -f data/riftbot.db data/riftbot.db-wal data/riftbot.db-shm
```

Unpack the archive and delete it:

```bash
sudo tar -xzf riftbot-data.tgz
```

```bash
rm riftbot-data.tgz
```

Run setup again to start the bot. Press Enter at each prompt to keep the values from the copied `.env`:

```bash
./scripts/setup.sh
```

## Troubleshooting

**The bot doesn't reply.**

- Check that it is running and what it says:

  ```bash
  ./scripts/logs.sh
  ```

- A `401 Unauthorized` error means the token is wrong or was revoked. Re-run the setup with the right one:

  ```bash
  ./scripts/setup.sh
  ```
- A `409 Conflict` error means **another copy is polling with the same token**: an old host, a test run on your laptop, or a second container. Stop the other one. Only one process can poll a bot at a time.
- If the bot replies "This bot is invite-only.", you aren't approved yet. The admin (the ID you entered) sends `/admin`, taps Invite, and shares the link.

**Riot errors, or a message about a changed query hash.** The bot reads events from Riot's public site, which sometimes changes its internal query IDs (hashes). The bot finds new ones by itself and messages the admin. If it can't, the admin gets a message, and results stay available from the last good refresh. Updating the bot can help, since newer versions know newer hashes:

```bash
./scripts/update.sh
```

If you have the new hash yourself, the admin can set it from Telegram by sending this to the bot:

```
/sethash <operation> <64-character hash>
```

**Healthcheck emails ("bot is down").** The bot pings healthchecks.io after each successful refresh (every 15 minutes), and Docker marks the container unhealthy if the last success is over 45 minutes old. Check:

```bash
docker compose ps
```

```bash
./scripts/logs.sh
```

If the host was off or offline, it recovers on its own once it's back. If the logs show repeated Riot errors, see the item above.

**The setup says the bot did not become healthy.** The logs it prints at the end show why. The usual causes are a wrong token, no internet from the host, or a failed image build (to see the build error, run this):

```bash
docker compose build
```


**Disk full.** Database backups and Docker images are the usual culprits. Remove old images:

```bash
docker image prune -af
```

Check what is using space:

```bash
du -sh data data/backups
```

```bash
df -h
```

Backups are capped at 7 files. Container logs are capped at 3 files of 10 MB each.

**`permission denied` running `docker`.** You were just added to the `docker` group; log out and back in. Until then, put `sudo` in front of the command, as below. The scripts do this automatically.

```bash
sudo docker compose ps
```

**Starting over.** To remove the bot but keep your data, run this:

```bash
docker compose down
```

To wipe everything, also delete the `data/` folder. This removes all users and watches.
