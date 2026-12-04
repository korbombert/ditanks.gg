# Ditanks: deploying to any provider, and running ads

This guide covers:
1. How the servers fit together
2. Picking a provider (comparison)
3. Setting up any Linux server (the common steps)
4. Provider-by-provider notes: Vultr, Akamai (Linode), DigitalOcean, Amazon Lightsail, Hetzner, Oracle Cloud, Railway, and others
5. Moving your data and logins off Railway
6. Running ads
7. Troubleshooting

Prices were checked in December 2026. They change, so confirm on the provider's page before you buy.

---

## 1. How the servers fit together

The same code runs on every server. What each one does depends on its settings:

| Role | What it runs | Size |
|---|---|---|
| **Hub** (one only) | The website, logins, **the only database**, the Discord bot and backups, *and* its own game region (e.g. Europe) | 1 vCPU / **2 GB** |
| **Region** (any number) | Its own arenas and World Mode. It reads and writes accounts on the hub over HTTPS | 1 vCPU / 1 GB |

- Players open the hub's website, pick a region, and the game connects to that region's server directly.
- Regions find the hub themselves: set `HUB_URL` and the shared `HUB_KEY` and they appear in the region picker within seconds.
- **You can mix providers.** For example, the hub could be on Hetzner in Germany and Tokyo on Vultr. Each server only needs a public address and HTTPS.
- **How many players fit:** about **50 at once per 1-vCPU server** at the strongest compression (`WS_DEFLATE_LEVEL=6`), or about 70 at `WS_DEFLATE_LEVEL=1`. If a region regularly has more, give it 2 vCPUs.
- **Traffic:** after compression each player uses roughly **0.05–0.09 GB per hour**. 1 TB a month covers about 11,000–20,000 player-hours.

---

## 2. Picking a provider

What matters for this game is a location near your players and traffic included in the price. Your locations are Frankfurt, US East and Tokyo.

| Provider | Frankfurt | US East | Tokyo | 3-server cost (approx.) | Traffic | Verdict |
|---|---|---|---|---|---|---|
| **Vultr** | ✅ | ✅ (New Jersey, Atlanta, Miami…) | ✅ | **$24/mo** ($12 + $6 + $6) | 3 + 2 + 2 TB plus a 2 TB free account pool, all pooled. Then $0.01/GB | **Recommended.** All three locations, simple |
| **Akamai (Linode)** | ✅ | ✅ (Newark, Washington) | ✅ (Tokyo, Osaka) | **~$22/mo** ($12 + $5 + $5) | 2 + 1 + 1 TB, pooled. Then $0.005/GB (cheapest extra traffic) | **Also great.** Tokyo is at standard prices |
| **DigitalOcean** | ✅ | ✅ (New York) | ❌ (nearest is Singapore) | ~$24/mo | From 1,000 GiB per $6 server. Then $0.01/GiB | Good, but no Japan |
| **Amazon Lightsail** | ✅ | ✅ (Virginia) | ✅ | ~$26/mo ($12 + $7 + $7) | 3 / 2 / 2 TB per server, *incoming traffic counts too*. Then $0.09/GB ($0.114 in Tokyo) | Works, but extra traffic costs ~10× more |
| **Hetzner** | ≈ (Nuremberg / Falkenstein) | ✅ (Ashburn) | ❌ (Singapore only) | Cheap in the EU | 20 TB in the EU, much less in the US and Singapore | Good for the **hub** only. Prices rose in 2026 and new-customer orders have been limited |
| **Oracle Cloud** | ✅ | ✅ (Ashburn) | ✅ | **Free** in one region | 10 TB/mo free | Free tier only in your *home* region, so it covers one server at most. ARM CPUs |
| **Railway** (current) | ❌ (Amsterdam) | ✅ (Virginia) | ❌ (Singapore) | Usage-based | $0.05/GB | Easiest, but no Frankfurt or Japan, and pricey traffic |

**Cheapest sensible setup:** Vultr or Akamai for all three. Spend more only on a region that gets busy.

---

## 3. Setting up any Linux server (the common steps)

These steps work on **any** provider that gives you an **Ubuntu 22.04 / 24.04 or Debian 12** server with a public IPv4 address. Intel/AMD and ARM both work.

### 3.1 Before you start
- **A domain you own** (e.g. `ditanks.gg`). Google AdSense needs one, and HTTPS uses it.
- Decide your addresses, for example:
  - `ditanks.gg` → the hub (Frankfurt)
  - `na.ditanks.gg` → US East
  - `asia.ditanks.gg` → Tokyo

### 3.2 Create the server
Use the provider's notes in section 4. In all cases: pick Ubuntu 24.04, the size from section 1, and add your SSH key.

### 3.3 Point the domain at it
In your DNS, add an **A record** for each address pointing at that server's IPv4 address.

> **Using Cloudflare for DNS?** Set these records to **"DNS only" (grey cloud)**, not "Proxied". Behind Cloudflare's proxy every player would appear to come from a Cloudflare address, which breaks bans and the anti-cheat.

Wait until `ping na.ditanks.gg` shows the new IP. That usually takes a few minutes.

### 3.4 Copy the game to the server
From your computer, in the folder that holds the project:
```
scp -r ditanks.gg-fixed-main root@SERVER_IP:/root/ditanks
```
If the provider gives you a user called `ubuntu` instead of `root` (Lightsail, Oracle), use `ubuntu@SERVER_IP:/home/ubuntu/ditanks`.

Alternatively, on the server: `git clone https://github.com/YOU/YOUR-REPO.git ditanks`. For a private repo, use a GitHub access token.

### 3.5 Run the setup script
SSH in (`ssh root@SERVER_IP`), go into the folder (`cd ditanks`), then:

**Hub (do this one first):**
```
sudo bash deploy/setup.sh hub ditanks.gg
```
It ends by printing the **hub key**. Keep it: the regions need it.

**Each region:**
```
sudo HUB_URL=https://ditanks.gg HUB_KEY=<hub key> bash deploy/setup.sh region na.ditanks.gg na "North America"
sudo HUB_URL=https://ditanks.gg HUB_KEY=<hub key> bash deploy/setup.sh region asia.ditanks.gg asia "Asia"
```

The script does the following:
- installs Node.js 22 and Caddy (automatic HTTPS certificates)
- copies the game to `/opt/ditanks`
- writes the settings to `/etc/ditanks/ditanks.env`
- adds swap on small servers
- opens ports 22, 80 and 443
- runs the game as a service that restarts itself if it crashes or the server reboots

### 3.6 Fill in the hub's secrets
```
sudo nano /etc/ditanks/ditanks.env
```
Copy in the values from your Railway service's **Variables** page:
- `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `ADMIN_*`, `ROLE_*`, `LEGAL_*`

Set `LEGAL_HOST` to your provider. It's shown in the privacy policy, e.g. `Vultr (The Constant Company, LLC, USA)` or `Akamai Technologies, Inc. (USA)`.

Save with Ctrl+O, Enter, Ctrl+X, then:
```
sudo systemctl restart ditanks
```

### 3.7 Everyday commands
| What | Command |
|---|---|
| See the live log | `journalctl -u ditanks -f` |
| Restart | `sudo systemctl restart ditanks` |
| Is it running? | `systemctl status ditanks` |
| Change settings | `sudo nano /etc/ditanks/ditanks.env`, then restart |
| **Update the game** | copy/pull the new code into the same folder, then `sudo bash deploy/setup.sh update` |
| HTTPS / proxy log | `journalctl -u caddy -f` |

`setup.sh update` keeps your settings and database. Update the hub and the regions at roughly the same time. Mixed versions still work together, but it's cleaner.

---

## 4. Provider-by-provider notes

### Vultr (recommended)
1. **Deploy +** → **Cloud Compute – Shared CPU** → **High Performance**. If that isn't offered in a location, **High Frequency** costs the same.
2. Choose the locations and sizes:
   - **Frankfurt**: 1 vCPU / 2 GB ($12)
   - **New Jersey** (or any US East city, same price): 1 vCPU / 1 GB ($6)
   - **Tokyo**: 1 vCPU / 1 GB ($6)
3. Image: **Ubuntu 24.04 x64**. Add your SSH key. Leave **Auto Backups off**: the hub already posts a database backup to Discord every 12 hours.
4. There's no cloud firewall to configure, because the script sets one up on the server.
5. Traffic is pooled across the account, and Vultr adds a free 2 TB. After that it's $0.01/GB.

### Akamai Cloud (Linode)
1. **Create → Linode**. Image **Ubuntu 24.04 LTS**.
2. Regions: **Frankfurt**, **Newark** or **Washington DC**, **Tokyo** (or Osaka).
3. Plans (**Shared CPU**):
   - hub: **Linode 2 GB** ($12)
   - regions: **Nanode 1 GB** ($5)

   If a region gets busy, use **Dedicated 4 GB** ($36), which gives steadier performance.
4. Set a root password and add your SSH key. Skip **Backups**.
5. Don't add a Cloud Firewall, or if you do, allow TCP 22, 80 and 443.
6. Extra traffic beyond the pooled allowance is $0.005/GB, the cheapest here.

### DigitalOcean
1. **Create → Droplets**. Regions: **Frankfurt (FRA1)**, **New York (NYC1/3)**. There is no Japan; **Singapore (SGP1)** is the closest for Asia.
2. Image **Ubuntu 24.04**, **Basic → Regular**:
   - hub: the 2 GB size
   - regions: 1 GB ($6, 1,000 GiB of traffic)
3. Add your SSH key. Leave the cloud firewall off, or allow TCP 22, 80 and 443.
4. Prices are the same in every region. Extra traffic is $0.01/GiB.

### Amazon Lightsail
1. **Create instance** → region **Frankfurt**, **N. Virginia**, **Tokyo** → **Linux/Unix → OS Only → Ubuntu 24.04**.
2. Plan:
   - hub: **$12** (2 GB, 3 TB)
   - regions: **$7** (1 GB, 2 TB)
3. **Networking tab → IPv4 Firewall → Add rule → HTTPS (443)**. HTTP (80) and SSH are open by default. Also attach a **static IP** (free while it's attached), otherwise the address changes when you stop and start the server.
4. Log in as `ubuntu` (not root). The commands in section 3 already use `sudo`.
5. **Watch the traffic:** incoming traffic counts towards the allowance too, and going over costs $0.09/GB ($0.114 in Tokyo). That's about 10× Vultr or Akamai.

### Hetzner
- **Locations:** Germany (Nuremberg/Falkenstein), Finland, USA (Ashburn, Hillsboro), Singapore. There's **no Japan**.
- **Best use:** the **hub in Germany**, where plans include **20 TB** of traffic. US and Singapore plans include much less traffic and cost more.
- **2026 caveats:** prices went up in mid-2026, and since late June 2026 Hetzner has limited new cloud servers for new customers. You may need to wait or try other plan types.
- **Steps:** Console → **Add Server** → location → **Ubuntu 24.04** → a **shared vCPU** plan with ≥ 2 GB for the hub → add your SSH key → **IPv4 on** (a public IPv4 costs a little extra) → create.
- There's no firewall by default, so the script's firewall is enough.

### Oracle Cloud (free tier)
- **Free, but in one region only.** Free resources only work in the **home region** you choose at sign-up, and you can't change it later. That covers **one** of your three servers (e.g. Frankfurt as the hub, or Tokyo). Popular home regions often run out of free capacity ("Out of host capacity").
- **How much is free:** Oracle's documentation lists 4 ARM cores and 24 GB of memory. Tech press reported a cut to 2 cores / 12 GB in June 2026, so check what your console shows. Either is far more than the game needs. Outbound traffic is 10 TB/month free.
- **Steps:**
  1. **Compute → Instances → Create**.
  2. Image **Canonical Ubuntu 24.04**.
  3. Shape: **Ampere (VM.Standard.A1.Flex)**, 1–2 OCPU, 6–12 GB. The game runs fine on ARM.
  4. Add your SSH key and create the instance.
- **Open the ports (two places):**
  1. In the instance's **subnet → Security List**, add **Ingress rules** for TCP **80** and **443** from `0.0.0.0/0`.
  2. Oracle's Ubuntu images also block ports inside the server itself. Run this **before** `setup.sh`:
     ```
     sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
     sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
     sudo netfilter-persistent save
     ```
- Log in as `ubuntu`.

### Railway (where you are now)
Railway doesn't use `setup.sh`: push to the GitHub repo it watches and it builds and runs `npm start`. It detects Railway automatically. To get the most from it:
- **Hub service:** keep a **Volume** mounted and set `DB_DIR` to its mount path, as you have now. Set `BASE_URL` to your custom domain.
- **Extra regions on Railway:** create another service from the **same repo** in another Railway region (**US East – Virginia**, **Southeast Asia – Singapore**, **US West – California**). Set these variables:
  ```
  REGION_ID=na
  REGION_NAME=North America
  HUB_URL=https://<your hub domain>
  HUB_KEY=<same value as the hub's HUB_KEY>
  ```
  Then **Settings → Networking → Generate Domain**. Railway's own address variable is picked up automatically, so regions don't need a volume or the Discord secrets.
- **Custom domain:** **Settings → Networking → Custom Domain** on the hub service. You need it for AdSense.
- **Limits to know:** there's no Frankfurt or Japan region, and traffic is $0.05/GB. Check the service's **Metrics → Network** after a day to see what the compression saved.

### Any other VPS (OVHcloud, Contabo, Scaleway, UpCloud, Kamatera, your own machine…)
If it gives you Ubuntu 22.04/24.04 or Debian 12 with a public IPv4 and lets ports 80/443 in, section 3 works unchanged. Before buying, check two things:
- **Is there a location near your players?** For Japan specifically, few budget providers have one: Vultr, Akamai, Lightsail and Oracle do.
- **How much traffic is included, and what does extra cost?** Prefer at least 1 TB included and ≤ $0.01/GB after.

The big clouds (AWS EC2, Google Cloud, Azure) also run the script, but they charge far more per GB of traffic. Lightsail is AWS's cheaper bundled option.

### Platforms that are *not* plug-and-play: Fly.io, Render, Heroku, Koyeb…
These run the game, but **don't use them as they are.** They're neither "Railway" nor "vps" to the code. In "local" mode every player would appear to have the same IP address, which breaks bans and the anti-cheat, and the hub also needs a persistent disk for its database. If you want one of these, ask for the small code change to read that platform's real-IP header first.

---

## 5. Moving your data and logins off Railway

1. **Get a backup.** In Discord, take the newest backup zip from the backup channel (one is posted every 12 hours).
2. **Restore it on the new hub:** in Discord, run the bot's **`/z-importbackup`** command with the zip attached. The hub swaps in that database.
3. **Update the login redirect addresses** to the new domain:
   - **Discord Developer Portal** → your app → **OAuth2 → Redirects** → add `https://ditanks.gg/auth/discord/callback`
   - **Google Cloud Console** → **APIs & Services → Credentials** → your OAuth client → **Authorised redirect URIs** → add `https://ditanks.gg/auth/google/callback`
4. **Test:** log in with Discord and with Google, check your coins and items, play a round in each region.
5. **Switch off Railway** once the new servers have run fine for a day or two, so you're not paying twice. Do it quickly if both have the Discord bot token, or the bot runs twice.

---

## 6. Running ads

Ads are built into the game and **off until you set them up**. They follow the rules that keep players happy and keep your account safe:
- Ads appear **only** on the menu, on the "You were killed!" screen, and as a full-screen ad **between rounds**, never while a tank is alive.
- There's at most one full-screen ad every 3 minutes per player, and none in a player's first 2 minutes.
- If an ad blocker stops the ads or there's no ad available, the game carries on immediately.
- The privacy policy updates itself to describe Google's ads and cookies, and a **"Privacy & cookie settings"** link appears under the menu.
- `https://yourdomain/ads.txt` is generated for you.
- The anti-cheat ignores Google's ad scripts, so players aren't flagged for your ads.

### 6.1 Requirements (Google AdSense)
- You must be **18 or over** (a parent or guardian can sign up for you).
- You need **your own domain** with your own content, which the game is. AdSense won't approve a `*.railway.app` or provider address.
- You need a **privacy policy**, which is built in at `/privacy-policy`.
- For visitors in the **UK, EEA and Switzerland**, Google requires a **certified consent tool (CMP)**. Google's own "Privacy & messaging" consent message is certified and free, and step 4 below turns it on.

### 6.2 Step by step
1. **Sign up** at **adsense.google.com** with the Google account that should receive payments. Add your site (`ditanks.gg`).
2. **Put Google's code on the site.** Copy your **publisher ID** (`ca-pub-` followed by 16 digits; shown under **Account → Settings → Account information**) into the hub's settings:
   - **VPS:** `ADSENSE_CLIENT=ca-pub-…` in `/etc/ditanks/ditanks.env`, then restart
   - **Railway:** add the variable `ADSENSE_CLIENT` to the hub service, and it redeploys

   That adds Google's code to every page and creates `ads.txt`.
3. **Request review.** In AdSense, under **Sites**, click **Request review**. Approval can take from a few days to a few weeks. Keep the site online and playable meanwhile.
4. **Turn on the consent message:** **Privacy & messaging → European regulations → Create message** → choose your site → publish. Do the same under **US state regulations** if offered.
5. **Turn Auto ads OFF** for the site: **Ads → By site → ditanks.gg → Auto ads off**. Auto ads would drop ads on top of the game, so the game places its own.
6. **After approval, create two ad units:** **Ads → By ad unit → Display ads**, choose **Fixed size**:
   - **"Menu"** – 728 × 90. The game shows it at 320 × 100 on phones.
   - **"Death screen"** – 300 × 250

   From each one's code, copy the `data-ad-slot` number into:
   ```
   ADSENSE_SLOT_MENU=1234567890
   ADSENSE_SLOT_DEATH=0987654321
   ```
   Then restart (VPS) or save the variables (Railway).
7. **Full-screen ads between rounds** usually earn the most. In AdSense, **apply for "H5 Games Ads"**. It's a separate beta programme with its own approval. Once you're approved, set `ADS_INTERSTITIAL=on`.

### 6.3 All ad settings
| Setting | Example | What it does |
|---|---|---|
| `ADSENSE_CLIENT` | `ca-pub-1234567890123456` | Turns ads on |
| `ADSENSE_SLOT_MENU` | `1234567890` | Banner under the main menu |
| `ADSENSE_SLOT_DEATH` | `0987654321` | Banner on the death screen |
| `ADS_INTERSTITIAL` | `on` / `off` | Full-screen ad between rounds (needs H5 Games approval) |
| `ADS_INTERSTITIAL_GAP` | `180` | Minimum seconds between two full-screen ads for one player |
| `ADS_FIRST_AFTER` | `120` | No full-screen ad in a player's first N seconds |
| `ADS_TEST` | `on` | Google's test ads, which earn nothing. Use this while setting up, then switch it off |
| `ADS_TXT` | `network.com, 123, DIRECT` | Extra `ads.txt` lines for other ad networks, separated by `\|` |

These go on the **hub** only, because it serves the website. Region servers don't need them.

### 6.4 Rules that protect your AdSense account
- **Never click your own ads**, and don't ask players to. AdSense closes accounts for this. Test with `ADS_TEST=on`.
- **Don't move the ad slots** next to buttons or onto the playing field. The positions were chosen to avoid accidental clicks.
- **Don't offer rewards for viewing or clicking ads** unless you're using H5 Games' official *rewarded* format, which follows its own rules.
- Keep `ads.txt` working. Check `https://ditanks.gg/ads.txt` shows your `pub-` line.

### 6.5 After switching ads on
- **First day:** check the admin panel's **Anticheat** page for new *"Browser functions hooked"* reports. If ad scripts trigger them, players could be flagged unfairly. Tell me and I'll exclude them.
- **AdSense reports** (Reports → By ad unit) show which slot earns. If the death-screen banner earns little and players complain, you can turn it off by clearing `ADSENSE_SLOT_DEATH`.
- Revenue depends heavily on where players are: UK, US and EU players are worth much more than others.

### 6.6 Other ways to earn from ads
| Option | How it works | Notes |
|---|---|---|
| **AdinPlay** (Venatus) | Ad network specialised in browser/.io games, with video, rewarded ads and banners | Apply on their site. They give you their own code after approval; ask me to wire it in next to AdSense. Add their lines to `ADS_TXT` |
| **CrazyGames / Poki / GameDistribution** | Game portals: they bring players and run the ads, and you get a revenue share | They need their own SDK and only allow their ads in that version. Treat it as a second version of the game that sends players to your servers. CrazyGames actively wants multiplayer games |

You can do both: your own site with AdSense, plus a portal version for more players.

---

## 7. Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Site doesn't load / HTTPS error | DNS not pointing at the server yet, or ports 80/443 blocked | `ping` the domain. Check the provider firewall (Lightsail, Oracle, cloud firewalls). Run `journalctl -u caddy -f` |
| "502 Bad Gateway" | The game isn't running | `journalctl -u ditanks -n 50` shows why. Often a typo in `/etc/ditanks/ditanks.env` |
| A region isn't in the picker | Wrong `HUB_URL` or `HUB_KEY` on that region | Make both match the hub exactly, restart the region, and check its log for `data hub reachable` |
| Logins fail after moving | Redirect address not updated | Section 5, step 3 |
| All players share one IP / wrong people banned | Cloudflare proxy (orange cloud) is on | Switch the DNS records to "DNS only" |
| Lag when a region is busy | CPU full | Set `WS_DEFLATE_LEVEL=1`, or resize that server to 2 vCPU |
| Server killed for memory | Too little RAM | Use 2 GB for the hub. The script adds swap on 1 GB servers |
| Ads don't show | Not approved yet, slot IDs missing, ad blocker, or test mode off before approval | Check AdSense **Sites** status, the slot settings, and try another browser |
| `Cannot find module …` on start | `package.json` / `package-lock.json` not updated | Use the versions from this release |
