# What is tested, what is partly tested, what is unverified

Updated at the end of each milestone. "Tested" means an automated test or a run that was looked at.

## Tested
- Storyboard validation, including 2 or 3 scenes, Enter option.
- Director ranking and storyboard writing, including refusal to pad.
- Repo link parsing, README intro, GitHub facts (with a fake GitHub).
- Private-network blocking: address checks, link checks, and a real browser being stopped from fetching `169.254.169.254` and `10.0.0.5`.
- Hostile pages: redirects out of the site, hidden delete buttons, Enter submitting a form, password fields.
- Rendering the demo app to a 1080x1920 MP4, with frames looked at.
- Audio: present, AAC, level measured.

## Partly tested
- Link to video on one real repo (`GoogleChromeLabs/squoosh`) on a GitHub runner: it ran and passed its own checks, but the video itself was not watched, and the picks were three near-identical sample images.
- Enter-key typing: implemented and unit-tested, not yet seen working on a real site.
- Real run on `todomvc.com/examples/vue/dist/` (GitHub runner): typed an item, pressed Enter, found the checkbox that appeared, rendered a 15s two-scene video and passed every automated check (size, length, not blank, screen moves, audio levels). The video itself has not been watched by me; the checkbox caption said `on` (fixed afterwards, see tests).
- Real run on `tastejs/todomvc` (the index page, GitHub runner): found the site, explored 22 controls, rendered, and then the final checks refused the video ("Scene 1 looks blank at 5s"). So the safety gate works, but I do not yet know whether the page really was blank or the blank-check is wrong for light, mostly-white pages. Needs someone to open the run's `scout/*.png` artifact.

## Bugs found by real runs and fixed in this milestone
- http to https redirect was treated as leaving the site.
- The repo's website link was fetched without a private-address check.
- A stuck page made the whole run hang for 30 minutes with no output (browser would not close). Now: one throwaway browser per trial, 4s close limit, 25s trial limit, 150s explore limit, 10 minute hard stop.

## Unverified
- Anything about how the audio sounds (only levels are measured).
- DNS rebinding between the check and Chromium's own lookup.
- Real sites other than the one above.

## Website and backend (branch product-m2)
Tested (automated, with a stand-in engine used only inside the tests): job lifecycle queued to done and failed, file downloads with Range requests, only whitelisted files served, refusal of private-network and malformed links, rate limit, queue cap, delete, 24-hour sweep, crash recovery, security headers, all pages return 200 and unknown pages return the 404 page.
Verified on GitHub (workflow `Website end to end`): the real server started, a link was POSTed to the API, the real engine made a video (todomvc Vue example), real stages were reported, and the MP4 downloaded through the API was probed as 1080x1920 h264 plus aac. Home page screenshotted at desktop and phone width: no sideways scroll, mobile menu fixed afterwards.
Not yet verified: the job, history, docs and legal pages in a real browser (screenshots), the video preview playing in a browser, and the quality of the video itself (nobody has watched it).

## Video look (branch product-m4)
Done and looked at (demo app frames): larger phone, smooth zoom in around the tapped spot and back out, first card shows the real app under the title. Suite 52/52.
Options (branch product-m5): three looks (cinematic, clean light, minimal black) and two music moods (calm, upbeat) or silent, chosen on the site and carried through the API and worker; SRT and VTT subtitles timed to the video. Frames of all three looks were viewed; the moods were rendered and level-checked but not listened to. Suite 56/56.
Not done: 16:9 and 1:1, animated captions, cursor styles, transitions between scenes, narration (voice), logo and brand colours, custom intro/outro text, duration choice, languages.

## Not built yet
Accounts and sign-in, voice narration, templates, other aspect ratios, zoom, a public deployment, monitoring, other aspect ratios, zoom, sitemap and structured data. See `docs/ARCHITECTURE.md`.
