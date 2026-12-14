# reporeel

Paste a live link, get a short vertical video of the app working. **Early: there is no video yet.**

What exists is the picking test: open a site at phone size, try its safe controls, and rank the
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
