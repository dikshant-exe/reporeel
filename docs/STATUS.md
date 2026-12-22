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

## Hardening, accounts, narration, Docker (branch product-m6)
Tested (automated, 80 tests): accounts (scrypt hashes, cookie flags, hashed session tokens, same message for wrong password and unknown email, login limits), IDOR, SQL injection strings, XSS in a real browser, CSRF and no CORS, rate limits, metrics protection, ETag, database migration and backup, secret scanning of the repo, narration (every line fits its slot, option-looking text is not run as an option), narration plus silent refused.
Looked at / measured: a demo render with a US female voice: five spoken lines landed in their slots (silence analysis), music ducks under them, peak -2 dB.
Verified on GitHub: the Docker image builds; started read-only with 3 GB, 2 CPU and 512-process limits it serves the site, and it made a real video through the API (todomvc Vue example, 1080x1920 h264 plus aac); the `Website end to end` run asked for the clean look, upbeat music and a US female voice and downloaded the video, subtitles and narration.wav; CI (tests and dependency audit) passed.
Not verified: how the voice sounds to a person (clearly synthetic), the sign-in pages and options panel in a browser, playing narration.wav from the site, the video quality by eye on real sites.
See docs/HARDENING.md for the 20-point checklist.

## Formats, captions, SEO (branch product-m7)
Built: square (1080x1080) and wide (1920x1080) layouts besides vertical, a 720 size, captions that slide and fade in, `--format` and `--resolution` on the command line, "Shape" and "Quality" in the site options, a sitemap, canonical links and structured data when `PUBLIC_URL` is set.
Tested: full suite (86 tests at the time) passed apart from one test of mine that caught an odd pixel value in the square layout, fixed and re-run; real renders in square 1080 and wide 720 are checked for size, length, non-blank and moving screen by `verify`.
Looked at: one frame of each of square and wide (phone, caption, dots, title card) in the demo app. Not looked at: the slide-in animation in motion, 720 output by eye, the new options on the site in a browser, real websites in the new shapes.
Not verified: that the layouts look right for sites with very wide or very tall pages; GitHub CI, Docker and end-to-end for this branch.

## Brand and length (branch product-m8)
Built: brand colour, title card text, end card text, a PNG/JPEG logo on the title and end cards (command line `--logo`, `--accent`, `--title`, `--cta`), and a short 15-second length (`--length short`). The site has options for colour, both texts and length. The logo has no upload on the site yet: it needs a file-upload route with its own limits, so it is command-line only for now.
Tested: full suite 89/89. The logo check reads the first bytes, refuses SVG, refuses files over 1 MB; the site refuses bad colours, lengths and text (including text starting with a dash, which could be read as a flag).
Looked at: a title card and an end card with an orange colour and a test logo. Not looked at: the options on the site in a browser, light colours on the clean look (contrast is not checked), a long title wrapping on the square and wide shapes.

## Logo upload, fades, deployment guide (branch product-m9)
Built: logo upload on the site (PNG or JPEG, up to 400 KB, checked by its bytes, SVG refused, kept with the job and deleted with it), a 0.2 second fade between scenes in each look's own colour, `docs/DEPLOY.md`.
Tested: full suite 90/90. A real bug was found and fixed: the worker cleared the job folder before the run and deleted the uploaded logo. In a real browser (Playwright) the form with a logo, title and square shape created a job and the logo file was saved; that job then failed only because this sandbox cannot reach GitHub.
Looked at: one frame in the middle of a fade on the clean look.
Not verified: the logo upload through a finished video made by the site (the sandbox cannot reach GitHub), the fade in motion, the deployment guide on any real host.

## Release candidate (branch release-candidate, commit on top of product-m9)
Integration: `product-m9` was verified with Git to contain all ten earlier branches and to sit directly on `main` (31 commits, `main` is its ancestor), so the release candidate is `main` plus that chain plus the repairs below. Nothing was merged into `main`.
Repairs: removed 76 MB of unused Python wheel files that PR #8 committed by mistake (they remain in history; a test now refuses large binaries); the server refuses to start on a wrong setting (`src/server/config.ts`); title and end cards faded through black on the clean look (now through the look's colour); README, ARCHITECTURE, HANDOFF rewritten, `docs/API.md` and `THIRD_PARTY.md` added.
Tested (this sandbox, final code): `npx tsx --test test/*.test.ts` 99 of 99 passed; `npx tsc --noEmit` clean. New real end-to-end tests (`test/journey.test.ts`): website → queue → worker → engine process → real browser on a local test site → downloaded files, with square 720, narration, logo, brand colour, title/end text and short length (probed: h264 720x720, aac, about 15 s, 8 files); and two real failing jobs (a page with nothing to press, an unreachable address) that fail in plain words with no video and a 404 for the video file.
Also run by hand: a real `reel` (not a stored storyboard) of the local site in wide 720 with every option at once, passed `verify`; a contact sheet across the whole video showed title card, captions sliding in and out, taps, the zoom, scene fades, logo on title and end cards, brand colour on dots and tag.
Blocked by the environment: Docker (no Docker daemon here; the GitHub `Docker image` workflow is the check), any real public website (this sandbox cannot reach GitHub or the open internet from the engine), downloading GitHub artifacts.
Not tested: audio by ear, the espeak voice, real-site video quality on this final build, several simultaneous visitors, a real host, DNS rebinding, a long-running server, 24-hour retention in real time.

## Not built yet
Cursor styles, languages beyond the voice list, email verification and password reset, an actual public deployment, alerting on the metrics, a chosen licence.

## Final verification round (security remediation, release candidate)
Tested: security fixes A1–A4 and B1–B6 (see `docs/HARDENING.md` for what is enforced where); the sign-up flow, a duplicate email, sign-in, account deletion and a cross-origin write from another page, in a real Chromium against the real server (`test/ui.test.ts`); proxy decisions for IPv6 answers and literals, and refusal of non-GET plain http and private CONNECT targets (`test/egress.test.ts`); logs holding no password, email, session token, link or delete code (`test/security.test.ts`). The Docker workflow shows, in the container: non-root, no capabilities, seccomp filter, sandbox active, server refuses to start unsandboxed, the egress firewall blocking host and private IPv4 targets, and a real 1080x1920 h264 video. The website end to end (link in, video, captions, narration, extra files) is checked by the `Website end to end` and Docker workflows on a live public site (todomvc).
Not verified: a real GitHub repository link through the full pipeline from this sandbox (it cannot reach GitHub; a repo without a website is covered with a local git clone plus the local server in tests); a real hostile DNS server (only a stand-in resolver); IPv6 egress filtering on a live IPv6 network; audio by ear; seccomp profile strength beyond "denies the listed syscalls" (it is a denylist written here); any real production host.
