# RepoReel: competitor study

Checked 13 December 2026. Based on READMEs, pull requests and search excerpts. **Nothing was installed or run**, so video quality is untested.

## Verdict

**Update, 14 December 2026:** continuing with the narrower edge under "What is still open".

**The original edge is taken.** Each of the three claimed edges already exists somewhere. I did not find one tool that does all of them as described, but this was not an exhaustive search.

| Claimed edge | Already done by |
|---|---|
| Zero config, explores by itself | demo-reel (no-script walkthrough), RunSight (heuristic mode, no API key) |
| Looks edited | scriptreel, demo-reel, reels-factory, RunSight (zoom and/or captions) |
| Editable plan, re-render | demo-reel (`--write-script`), scripted tools by design |

## The four you listed

| Project | What it does | Where it falls short for us | Licence | How read |
|---|---|---|---|---|
| [reels-factory](https://github.com/leonardo-carnevalli/reels-factory) | YAML script to 1080x1920 reel: phone-sized Chromium, ffmpeg captions and branding, Reels/TikTok safe area | You write the script | MIT | Search excerpt |
| [demo-reel](https://github.com/mogesjohnson/demo-reel) | Walks a URL with or without a script; captions, click zoom, can write a script from headings, nav, main button and first form; GitHub Action | Default output is 1280x720. Vertical preset not confirmed. Targets chosen by page structure; I saw no scoring of moments | Not confirmed | Search excerpts and PRs |
| [scriptreel](https://github.com/99proteam/scriptreel) | YAML to video with animated cursor, auto-zoom, captions, frame, `reel` size | You write the script. Default viewport is desktop | MIT | README |
| [auto_demo](https://github.com/wranngle/auto_demo) | Flow file to deterministic video; vertical export; Actions template | Vertical is a crop or letterbox of a recording. `from-url` drafts from a mock fixture by default and needs a goal | MIT | README |

## Others found

| Project | Overlap | Gap | Licence |
|---|---|---|---|
| [RunSight](https://github.com/Abm32/runsight) | Explores an app in a browser and outputs an edited video, free without a key | Examples run a local project folder; live-URL and vertical support not confirmed | Not confirmed |
| [Suryodev](https://github.com/suhasbhairav/suryodev) | URL to narrated video, writes a scene plan | Needs OpenAI or a local Ollama model; shows screenshots beside slides | MIT |

The [awesome-claude-video-skills list](https://github.com/zhuyansen/awesome-claude-video-skills) has many more "URL to promo video" agent skills. I read only part of it.

## What is still open

A narrower claim: **RepoReel measures which interactions visibly change the page, picks the best three, and writes down why.** For a live URL, at phone size, with no key.

Each storyboard scene would carry its score and reason, for example: `tap "Add to list": 34% of screen changed`.

This is only worth building if the picks are good. Test that first.

## Plan if you go ahead

1. **Picking spike:** Scout plus a simple scorer on 5 public sites. Output is a ranked list with screenshots, no video. Pass: on at least 3 of 5 sites, you agree with at least 2 of the top 3.
2. Record a storyboard into a vertical MP4.
3. One strong template.
4. GitHub Action, 10-site field test, landing page, launch reel.

## Biggest risks

- Visual change is not the same as interesting. Cookie banners and menus score high.
- Safe exploring limits what can be shown: many apps only come alive after a form or login.
- A button can delete or send something without being a form. Block writing requests at the network level, not by button label.
- Recording smoothness on GitHub runners is unverified.
