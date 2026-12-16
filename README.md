# reporeel

Paste a live link, get a short vertical video of the app working. **Early: you write the storyboard by hand for now.**

```
npm run demo   # records examples/tasks.storyboard.json into out/demo/reel.mp4
```

Needs Node 22, ffmpeg and Chromium (`npx playwright install chromium`).

Also the picking test: open a site at phone size, try its safe controls, and rank the
moments where something visibly happens.

```
npm install
npx playwright install chromium
npm run pick -- https://your-site.example
```

Results land in `out/<site>/report.md` with before and after screenshots.

On GitHub: **Actions → Picking test**. It runs the sites in `sites.txt`; download the `picks` artifact.

- [Where the project stands and what is next](docs/HANDOFF.md)
- [Competitor study](docs/COMPETITORS.md)

## Make a reel from a repo link

```
npm run reel -- https://github.com/owner/repo
npm run reel -- https://some-live-site.example   # or a live link directly
```

RepoReel reads the repo (description, topics, README intro), finds where it runs (the repo's website field, then GitHub Pages, then a static `index.html` in the repo), opens it at phone size, tries the safe controls, keeps the 3 moments that visibly change the screen, writes `storyboard.json` itself, and renders a 20s 1080x1920 video with generated music and tap sounds. Options: `--out <folder>`, `--music <file>` (a track you are allowed to use), `--silent`.

If it cannot find 2 or more real moments it stops with a plain-English reason instead of making a weak video.

On GitHub: Actions, "Make a reel", Run workflow, paste the link. The video is in the run's artifacts.

