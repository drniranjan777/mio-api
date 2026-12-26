# Deploying Mio Doctors on a Hostinger Ubuntu VPS

| What | Where |
|---|---|
| API (Node.js + MongoDB) | **https://api.miodoctors.com** → `https://api.miodoctors.com/api/v1` |
| Admin panel (React build) | **https://admin.miodoctors.com** |
| Server | Hostinger KVM VPS, **Ubuntu 24.04 LTS** (22.04 works too — see notes) |
| Code | GitHub (private): `drniranjan777/mio-api` → `/var/www/miodoctors/backend`, `drniranjan777/mio-admin` → `/var/www/miodoctors/admin` |

Everything runs on one VPS: Nginx (HTTPS, reverse proxy) → Node API on `127.0.0.1:4000` → MongoDB on `127.0.0.1:27017`. Only ports 22, 80 and 443 are open.

> **Use `https://` for both.** The API carries login tokens and OTPs; plain `http://api…` must never be used. Step 8 gets free Let's Encrypt certificates and redirects HTTP → HTTPS automatically.

---

## Before you go live — two things only you can provide

| Feature | State today | On the live server until added |
|---|---|---|
| **SMS for OTP** (doctor / MR / receptionist sign-in) | Only a development provider exists | App sign-in answers *"Sign-in by SMS is not available yet"*. The **admin panel works fully**. |
| **Online payments** (MR plans) | Only a mock provider exists | `PAYMENTS_ENABLED=false`: checkout says *"Online payments are not available yet"*; the free doctor plan still works. |

To open the app to real users, choose an SMS gateway (e.g. **MSG91** — needs DLT registration of your sender ID and OTP template in India) and a payment gateway (e.g. **Razorpay**). Share the API keys securely and they plug in behind `sms.provider.js` / `payment.provider.js` without other changes.

---

## Step 1 — Create the VPS (Hostinger hPanel)

1. hPanel → **VPS** → choose your plan → **Operating System**: *Ubuntu 24.04* (plain OS, no panel).
2. Set a strong root password and, better, **add your SSH public key** (hPanel → VPS → *Settings* → *SSH keys*).
   No key yet? On your Windows PC (PowerShell): `ssh-keygen -t ed25519` → copy the text of `C:\Users\<you>\.ssh\id_ed25519.pub` into hPanel.
3. Note the VPS **public IPv4 address** (and IPv6 if shown).
4. If you enable Hostinger's own firewall (hPanel → VPS → *Firewall*), allow **TCP 22, 80, 443**.

## Step 2 — Point the subdomains to the VPS (DNS)

Where `miodoctors.com` is managed (hPanel → **Domains** → *miodoctors.com* → **DNS / Nameservers**), add:

| Type | Name | Points to | TTL |
|---|---|---|---|
| A | `api` | *VPS IPv4* | 300 |
| A | `admin` | *VPS IPv4* | 300 |
| AAAA *(optional)* | `api` / `admin` | *VPS IPv6* | 300 |

Check from your PC (wait 5–30 minutes): `nslookup api.miodoctors.com` and `nslookup admin.miodoctors.com` must show the VPS IP. **Certificates in step 8 fail until this works.**

## Step 3 — First login and server hardening

From your PC:

```bash
ssh root@YOUR_VPS_IP
```

On the server (as root):

```bash
# Updates + basic tools
apt update && apt -y full-upgrade
apt -y install curl git ufw fail2ban unattended-upgrades ca-certificates gnupg
timedatectl set-timezone Asia/Kolkata

# A normal user for deployments (you log in as this from now on)
adduser deploy                       # choose a strong password
usermod -aG sudo deploy
rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy   # copies your SSH key (skip if you log in with a password)

# Firewall: only SSH + web
ufw allow OpenSSH
ufw allow 'Nginx Full' 2>/dev/null || { ufw allow 80/tcp; ufw allow 443/tcp; }
ufw --force enable

# Automatic security updates + brute-force protection
dpkg-reconfigure -f noninteractive unattended-upgrades
systemctl enable --now fail2ban
```

**Test in a second window** that `ssh deploy@YOUR_VPS_IP` works. Then turn off root and password logins:

```bash
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/; s/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
# Ubuntu images on Hostinger ship a cloud-init file that re-enables passwords — neutralise it:
sudo sed -i 's/^PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config.d/*.conf 2>/dev/null || true
sudo sshd -t && sudo systemctl restart ssh
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication)'   # both must say "no"
```

(Skip the `PasswordAuthentication no` parts if you did not set up an SSH key — you would lock yourself out. Hostinger's hPanel *Browser terminal* still works as an emergency console.)

## Step 4 — Install Node.js 24, Nginx, PM2 and Certbot

Log in as **deploy** from now on: `ssh deploy@YOUR_VPS_IP`

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs nginx certbot python3-certbot-nginx
sudo npm install -g pm2
node -v    # v24.x
```

## Step 5 — Install MongoDB 8 (local, password-protected)

```bash
# MongoDB 8 needs a CPU with AVX — Hostinger KVM plans have it. Check:
grep -m1 -o avx /proc/cpuinfo || echo "NO AVX: use MongoDB Atlas instead (see notes)"

curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc | sudo gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu $(. /etc/os-release; echo $VERSION_CODENAME)/mongodb-org/8.0 multiverse" \
  | sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list
sudo apt update && sudo apt -y install mongodb-org
sudo systemctl enable --now mongod
```

## Step 5b — Install Redis (shared rate limits for multiple API workers)

The API runs one worker per CPU (PM2 cluster mode). Their rate-limit counters (OTP requests, admin logins, requests per minute) must be shared, so they live in Redis. Redis listens only on the server itself:

```bash
sudo apt -y install redis-server
# Local only, no disk snapshots needed (counters are short-lived), bounded memory:
sudo sed -i -e 's/^#\? *bind .*/bind 127.0.0.1 -::1/'             -e 's/^#\? *supervised .*/supervised systemd/'             -e 's/^#\? *maxmemory .*/maxmemory 64mb/'             -e 's/^#\? *maxmemory-policy .*/maxmemory-policy volatile-ttl/' /etc/redis/redis.conf
sudo systemctl enable --now redis-server && sudo systemctl restart redis-server
redis-cli ping    # PONG
```

`.env` already has `REDIS_URL=redis://127.0.0.1:6379/0`. To run a single API process instead (no Redis), leave `REDIS_URL` empty: the API then refuses to start in cluster mode, and `ecosystem.config.cjs` starts one fork-mode process. If Redis goes down while the API runs, requests keep working (without rate limits, logged as `Redis connection error`) until it is back.

The database users and password are created in **step 7** from your `.env` (after the code is on the server) — nothing to type here.

## Step 6 — Get the code from GitHub (read-only deploy keys)

The repositories are private, so the server gets its own **read-only** key per repository (no personal password or token on the server).

On the server:

```bash
ssh-keygen -t ed25519 -N "" -C "vps mio-api"   -f ~/.ssh/mio_api
ssh-keygen -t ed25519 -N "" -C "vps mio-admin" -f ~/.ssh/mio_admin
cat >> ~/.ssh/config <<'EOF'
Host github-mio-api
  HostName github.com
  User git
  IdentityFile ~/.ssh/mio_api
  IdentitiesOnly yes
Host github-mio-admin
  HostName github.com
  User git
  IdentityFile ~/.ssh/mio_admin
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
cat ~/.ssh/mio_api.pub      # copy → GitHub mio-api   → Settings → Deploy keys → Add (leave "write" OFF)
cat ~/.ssh/mio_admin.pub    # copy → GitHub mio-admin → Settings → Deploy keys → Add (leave "write" OFF)
```

Then clone:

```bash
sudo mkdir -p /var/www/miodoctors/uploads /var/log/miodoctors
sudo chown -R deploy:deploy /var/www/miodoctors /var/log/miodoctors
git clone git@github-mio-api:drniranjan777/mio-api.git     /var/www/miodoctors/backend
git clone git@github-mio-admin:drniranjan777/mio-admin.git /var/www/miodoctors/admin
ls /var/www/miodoctors      # admin  backend
```

(Answer `yes` the first time SSH asks to trust github.com.)

## Step 7 — Configure and start the API

```bash
cd /var/www/miodoctors/backend
cp deploy/backend.env.production.example .env
chmod 600 .env
openssl rand -hex 48      # run twice: one value for JWT_ACCESS_SECRET, one for OTP_PEPPER
nano .env
```

In `.env` fill in:

- `JWT_ACCESS_SECRET`, `OTP_PEPPER` → the two random values
- `PUBLIC_BASE_URL` (already `https://api.miodoctors.com`) and `UPLOADS_DIR` (`/var/www/miodoctors/uploads`, outside the code so deploys never touch images)
- `SEED_ADMIN_EMAIL` → your admin email; `SEED_ADMIN_PASSWORD` → **at least 12 characters** (production rule)
- `REDIS_URL` (already `redis://127.0.0.1:6379/0`, step 5b) and optionally `API_INSTANCES` (empty = one worker per CPU; `2` is a good start on a 2-vCPU VPS that also runs MongoDB)
- `MONGODB_URI` → leave `CHANGE_ME` as is (a strong password is generated next), or put your own `mio_app` password there (letters and digits only)

Create the database users and switch on MongoDB authentication — the passwords come from `.env`, nothing is shown on screen:

```bash
bash deploy/setup-mongo-users.sh
```

It prints `Authentication is on and the API can connect…`. The MongoDB super-user (`mongoAdmin`) password is saved in `/root/mongo-admin-password.txt` (`sudo cat` it only if you need it).

Install, build and start everything:

```bash
bash /var/www/miodoctors/backend/deploy/deploy.sh   # pulls, installs deps, runs DB migrations, builds admin, starts API, health check
cd /var/www/miodoctors/backend && npm run seed  # first admin + plans, FAQs, terms, admin roles
```

Do **not** run `npm run seed:demo` on the live server (it creates demo doctors and appointments).

After the seed, remove the password from the file: `nano .env` → delete the value of `SEED_ADMIN_PASSWORD` (to change it later use `npm run admin:password`).

Make the API start on reboot:

```bash
pm2 startup systemd -u deploy --hp /home/deploy    # copy-paste the sudo command it prints
pm2 save
pm2 install pm2-logrotate                           # keeps log files small
```

## Step 8 — Nginx + free HTTPS certificates

```bash
sudo cp /var/www/miodoctors/backend/deploy/nginx/api.miodoctors.com.conf   /etc/nginx/sites-available/
sudo cp /var/www/miodoctors/backend/deploy/nginx/admin.miodoctors.com.conf /etc/nginx/sites-available/
sudo ln -s /etc/nginx/sites-available/api.miodoctors.com.conf   /etc/nginx/sites-enabled/
sudo ln -s /etc/nginx/sites-available/admin.miodoctors.com.conf /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo sed -i 's/# server_tokens off;/server_tokens off;/' /etc/nginx/nginx.conf
sudo nginx -t && sudo systemctl reload nginx

# Certificates + automatic HTTP → HTTPS redirect (answers: your email, agree, redirect)
sudo certbot --nginx -d api.miodoctors.com -d admin.miodoctors.com --redirect
sudo certbot renew --dry-run      # auto-renewal check
```

## Step 9 — Check it works

From your PC:

```bash
curl https://api.miodoctors.com/api/v1/health
```

→ `{"success":true,"data":{"status":"ok"}}`

- Open **https://admin.miodoctors.com** → sign in with the `SEED_ADMIN_EMAIL` and password from step 7.
- `curl http://api.miodoctors.com/api/v1/health` should redirect (301) to HTTPS.
- From outside, port 4000 and 27017 must **not** answer (only Nginx is public).

**Banner video uploads** need their own nginx rule (21 MB; everything else is limited to 3 MB). `deploy.sh`
does not change nginx, so a server set up before 16 Oct 2026 lacks it and refuses every video over the limit.
Open `/etc/nginx/sites-available/api.miodoctors.com.conf` and copy the whole
`location = /api/v1/admin/uploads/videos { … }` block from `deploy/nginx/api.miodoctors.com.conf` into the
`server` block that listens on **443** (certbot's lines stay as they are). Then
`sudo nginx -t && sudo systemctl reload nginx`.

Once HTTPS works everywhere, you can add HSTS: in both `/etc/nginx/sites-available/*.conf` HTTPS blocks add
`add_header Strict-Transport-Security "max-age=31536000" always;` then `sudo nginx -t && sudo systemctl reload nginx`.

## Step 10 — Point the mobile app at the live API

On your PC, in the Flutter project (`mioapp` repository):

```bash
flutter build apk --release --dart-define=API_BASE_URL=https://api.miodoctors.com/api/v1
```

The APK is in `build\app\outputs\flutter-apk\app-release.apk`. For the Play Store you also need a release signing key (the current build uses the debug key) and `flutter build appbundle` with the same `--dart-define`.

## Step 11 — Daily database backup

```bash
sudo apt -y install mongodb-database-tools
chmod +x /var/www/miodoctors/backend/deploy/backup-mongo.sh
sudo mkdir -p /var/backups/miodoctors && sudo chown deploy:deploy /var/backups/miodoctors
/var/www/miodoctors/backend/deploy/backup-mongo.sh && ls -lh /var/backups/miodoctors   # test once
crontab -e     # add this line:
# 30 2 * * * /var/www/miodoctors/backend/deploy/backup-mongo.sh
```

Each run saves the database and the uploaded images (`mio_uploads_*.tar.gz`). Backups stay 14 days on the server. Also copy them off the server regularly (e.g. download with `scp`, or Hostinger's VPS snapshots in hPanel). Restore: `mongorestore --uri="<MONGODB_URI>" --archive=FILE.gz --gzip --drop`.

---

## Updating to a new version

1. Push your changes to `mio-api` / `mio-admin` on GitHub (branch `main`).
2. On the server:

```bash
bash /var/www/miodoctors/backend/deploy/deploy.sh
```

It pulls both repositories, installs, applies pending database migrations (`npm run migrate`), rebuilds the admin panel and restarts the API. `.env` and your data are kept (`.env` is never in Git; migrations only add or adjust what a release needs).

## Everyday commands

| Task | Command |
|---|---|
| Database migrations | `npm run migrate:status` · `npm run migrate` · roll back the last one: `npm run migrate:down` (in `backend/`) |
| API status / logs | `pm2 status` (one line per worker) · `pm2 logs mio-api --lines 100` |
| Restart API | `pm2 reload mio-api` (cluster mode: workers restart one by one, no downtime) · `pm2 restart mio-api` |
| Redis | `sudo systemctl status redis-server` · `redis-cli ping` · current limits: `redis-cli --scan --pattern 'mio:rl:*'` |
| Nginx logs | `sudo tail -f /var/log/nginx/api.miodoctors.error.log` |
| MongoDB status | `sudo systemctl status mongod` |
| Certificates | `sudo certbot certificates` |
| Reset the owner admin password | edit `SEED_ADMIN_*` in `.env` → `npm run admin:password` → clear the password again |

## Notes

- **Ubuntu 22.04:** identical steps; the MongoDB repo line picks `jammy` automatically.
- **No AVX / prefer managed DB:** create a free/paid cluster on MongoDB Atlas, allow only the VPS IP, and put its `mongodb+srv://…` URI in `MONGODB_URI`; skip step 5 and step 11 (Atlas has backups).
- **Optional extra protection for the admin panel:** restrict it to your office IPs by adding `allow 1.2.3.4; deny all;` inside the `location /` block of `admin.miodoctors.com.conf`.
- **Scaling / what is shared between workers:** rate-limit counters → Redis; OTPs, refresh tokens, sessions, ID counters → MongoDB; uploaded images → `UPLOADS_DIR` on this server's disk (fine for several workers on one server; a second server would need shared storage). Each worker keeps only a 60-second cache of the doctor-city count and a dummy password hash in memory, which needs no sharing. Only worker 0 syncs MongoDB indexes at start-up. Load test numbers: `docs/LOADTEST.md`.
- **Secrets:** `.env` is readable only by the `deploy` user (`chmod 600`). Never commit it or paste it in chat/email.
