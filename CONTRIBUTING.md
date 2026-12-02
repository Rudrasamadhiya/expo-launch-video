# Contributing

Thanks for helping! Bug reports, new motion effects, studio improvements and docs fixes are all welcome.

## How changes get in

`main` is protected: every change, including the maintainer's, goes through a pull request.

1. **Find or open an issue (recommended).** Look for [`good first issue`](https://github.com/Rudrasamadhiya/expo-launch-video/labels/good%20first%20issue) and [`help wanted`](https://github.com/Rudrasamadhiya/expo-launch-video/labels/help%20wanted). Comment that you're taking it so nobody duplicates work. Small fixes (typos, docs) can skip the issue.
2. **Fork and branch.** Name the branch after the change, e.g. `fix/tap-offset` or `feat/new-tool`.
3. **Open a pull request** against `main`. The template asks for a linked issue (`Closes #123`); it's optional but helps track progress.
4. **CI must pass** on Linux, macOS and Windows, and review comments must be resolved.
5. **Squash merge.** The maintainer merges; your commits become one commit with you as the author.

Dependency updates come from Dependabot and follow the same rules.

## Setup

```bash
git clone https://github.com/Rudrasamadhiya/expo-launch-video
cd expo-launch-video
npm install
npm test
```

## Layout
| Path | What |
|---|---|
| `server/mcp.mjs` | MCP server: `app_*` tools from expo-mcp-bridge + `video_*` tools |
| `server/capture.mjs` | Stills, full-page scroll captures, screen recordings |
| `server/director.mjs` | Auto-planning: timing, zooms, captions, callouts, pop-outs |
| `server/project.mjs` | Project model and edit operations (`applyOps`) |
| `server/prompt.mjs` | Studio prompt parser (no AI needed) |
| `server/ai.mjs` | Optional Claude edits when Anthropic credentials exist |
| `server/studio-server.mjs` | Studio HTTP server, live events, render hand-off |
| `studio/render.js` · `motion.js` · `audio.js` | Frame renderer, motion graphics, sound design (shared by preview and export) |
| `studio/studio.js` | The editor UI and MP4 export |

The renderer is a pure function of time — keep it that way so preview and export always match.

## Trying changes in a real app
```bash
npm pack            # in this repo (and in expo-mcp-bridge if you changed it)
cd ../your-expo-app
npm i --no-save ../expo-launch-video/expo-launch-video-<version>.tgz
npx expo start --clear
```

## Releasing
Bump `version` in `package.json` and `server.json`, add a `CHANGELOG.md` entry and open a PR. After it merges: `npm publish` and create a GitHub release `v<version>`.
