// MCP server for AI agents: everything expo-mcp-bridge offers (app_* tools to
// drive the phone) plus video_* tools to capture screens, plan the launch
// video, edit it, collaborate through the studio and render the MP4.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Hub } from 'expo-mcp-bridge/server/hub.mjs';
import { registerAppTools } from 'expo-mcp-bridge/server/mcp.mjs';
import { Project, summary } from './project.mjs';
import { findFocus } from './director.mjs';
import { captureScreen, captureTap, recordScreen } from './capture.mjs';
import { Studio } from './studio-server.mjs';

const { version: VERSION } = createRequire(import.meta.url)('../package.json');
const log = (...a) => process.stderr.write('[expo-launch-video] ' + a.join(' ') + '\n');
const text = (s) => ({ content: [{ type: 'text', text: s }] });
const wrap = (fn) => async (args) => {
  try { return await fn(args || {}); } catch (err) { return { content: [{ type: 'text', text: 'Error: ' + (err?.message || String(err)) }], isError: true }; }
};

/** App name, description and icon from the Expo config, used for the intro/outro. */
export function readAppInfo(root, project) {
  const s = project.data.settings;
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')); } catch {}
  const expo = cfg?.expo || cfg || {};
  if (!s.appName && expo.name) s.appName = expo.name;
  if (!s.tagline && expo.description) s.tagline = expo.description;
  const icon = expo.icon || expo.android?.adaptiveIcon?.foregroundImage;
  if (!s.icon && icon && fs.existsSync(path.join(root, icon))) {
    fs.copyFileSync(path.join(root, icon), path.join(project.assetsDir(), 'icon' + path.extname(icon)));
    s.icon = 'icon' + path.extname(icon);
  }
}

function describeAsset(a) {
  const parts = [`${a.id} ${a.route || ''} "${a.title}"`.replace(/\s+/g, ' '), `${a.elements.length} elements`];
  if (a.scroll) parts.push(`scrolls ${(a.scroll.contentH / a.scroll.viewport.h).toFixed(1)} screens`);
  if (a.scrollError) parts.push('scroll capture failed: ' + a.scrollError);
  const f = findFocus(a);
  if (f) parts.push('zoom candidate: ' + f.reason);
  if (a.tap) parts.push(`tap "${a.tap.label}" → ${a.tap.after}`);
  return parts.join(' · ');
}

export async function startServer({ root = process.cwd() } = {}) {
  const dir = process.env.LAUNCH_VIDEO_DIR || path.join(root, 'launch-video');
  const project = new Project(dir);
  readAppInfo(root, project);
  const hub = new Hub({ log });
  await hub.start();
  const studio = new Studio(project, { log });
  await studio.start();

  const server = new McpServer({ name: 'expo-launch-video', version: VERSION });
  registerAppTools(server, hub);

  // MCP tool annotations: tell clients what a tool does to the world.
  const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const act = (o = {}) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...o });
  const WHERE = `Captures are saved in ${dir} (project.json plus assets/).`;

  server.registerTool('video_capture', {
    title: 'Capture app screens',
    description: 'Capture still screens of the running app for the launch video: a screenshot, every element\'s position (used for zooms and callouts) and, by default, the full scroll content. '
      + 'Give routes to visit and capture several screens in one call, in the order they should appear; with no routes it captures the screen currently showing. Navigating to a route changes what the phone shows but no app data. '
      + 'Each call adds new captures; remove a bad one with video_edit {op:"drop"}. For live motion use video_record; for a tap leading to the next screen use video_capture_tap. '
      + WHERE + ' Returns one line per capture: id, route, title, element count, scroll length and suggested zoom, plus the studio URL.',
    inputSchema: {
      routes: z.array(z.string()).optional().describe('expo-router paths to capture in video order, e.g. ["/dashboard", "/analytics"] (default: just the current screen).'),
      name: z.string().optional().describe('Name for the current screen when routes is empty, e.g. "home"; used in captions and to refer to the scene.'),
      scroll: z.boolean().optional().describe('Also capture the full scroll content so the video can scroll through it (default true).'),
    },
    annotations: act(),
  }, wrap(async ({ routes, name, scroll }) => {
    const out = [];
    if (routes && routes.length) {
      for (const route of routes) {
        try { out.push(describeAsset(await captureScreen(hub, project, { route, scroll: scroll !== false }))); } catch (err) { out.push(`${route}: failed - ${err.message}`); }
      }
    } else {
      out.push(describeAsset(await captureScreen(hub, project, { name, scroll: scroll !== false })));
    }
    return text(out.join('\n') + `\nStudio: ${studio.url}`);
  }));

  server.registerTool('video_record', {
    title: 'Screen-record the phone',
    description: 'Record a short live clip of the app (real frames at about 6-12 fps) that plays in the video as motion: a page opening with its loading and entrance animations, a smooth scroll, or a tap mid-way. '
      + 'Optionally navigates to route first. The tap runs the app\'s real handler, so do not tap buttons that send, pay or delete. Use video_capture for still screens. '
      + WHERE + ' Returns the capture line plus frame count, duration and fps, and warns if a modal is left open.',
    inputSchema: {
      route: z.string().optional().describe('expo-router path to open at the start; its opening is recorded live (default: record the current screen).'),
      name: z.string().optional().describe('Name for this clip, used in captions and to refer to the scene.'),
      seconds: z.number().positive().max(15).optional().describe('Recording length in seconds, up to 15 (default 4).'),
      scroll: z.union([z.boolean(), z.number()]).optional().describe('Scroll smoothly while recording: true for most of the page, or a distance in dp (default no scroll).'),
      scrollFrom: z.number().min(0).max(1).optional().describe('When the scroll starts, as a fraction of the recording (default 0.5, so the page loads first).'),
      liveLoad: z.boolean().optional().describe('Record the page opening when route is given (default true).'),
      tap: z.string().optional().describe('Visible text of an element to tap during the recording.'),
      tapAt: z.number().min(0).optional().describe('Second at which to tap (default: halfway).'),
    },
    annotations: act(),
  }, wrap(async (a) => {
    const asset = await recordScreen(hub, project, a);
    const r = asset.recording;
    const modalOpen = r.frames.length && r.frames[r.frames.length - 1].overlay;
    return text(`${describeAsset(asset)} · recorded ${r.frames.length} frames in ${r.seconds}s (${r.fps} fps, ${r.action})`
      + (modalOpen ? '\n⚠ A modal is still open on the phone and covers every screen: close it (app_snapshot, then tap its close button) before the next shot.' : ''));
  }));

  server.registerTool('video_capture_tap', {
    title: 'Capture a tap interaction',
    description: 'Capture an interaction as two linked screens: the current screen, a real tap on one element, and the screen it leads to. In the video it plays as an animated finger with a ripple, then the transition. '
      + 'Pick the element with one of ref (from app_snapshot), text or testID. The tap runs the app\'s real handler, so choose navigation buttons, not ones that send, pay or delete. '
      + WHERE + ' Returns one capture line for the screen before and one for after.',
    inputSchema: {
      ref: z.string().optional().describe('Element ref from the latest app_snapshot, e.g. "e4".'),
      text: z.string().optional().describe('Visible label of the element to tap.'),
      testID: z.string().optional().describe('testID of the element to tap.'),
      name: z.string().optional().describe('Name for the screen before the tap.'),
    },
    annotations: act(),
  }, wrap(async ({ name, ...target }) => {
    const { before, after } = await captureTap(hub, project, target, { name });
    return text(describeAsset(before) + '\n' + describeAsset(after));
  }));

  server.registerTool('video_plan', {
    title: 'Auto-plan the timeline',
    description: 'Build the whole video timeline automatically from every capture: an intro with the app name and icon, one scene per capture with timing, zooms on key elements, scroll speed-ups and captions, then an outro with the call to action. '
      + 'Destructive: it replaces the current timeline, including manual edits, so run it once after capturing and refine with video_edit. Needs at least one capture. '
      + 'Returns the new timeline summary (scenes, durations, captions) and the studio URL.',
    inputSchema: {
      targetSeconds: z.number().positive().optional().describe('Desired total length in seconds (default: each scene gets a length that fits its content).'),
      format: z.enum(['landscape', 'portrait', 'square']).optional().describe('"landscape" 1920x1080 (default; site, YouTube), "portrait" 1080x1920 (Reels, Shorts, stores), or "square" 1080x1080.'),
      appName: z.string().optional().describe('App name for the intro and outro (default: name from app.json).'),
      tagline: z.string().optional().describe('One-line pitch under the name (default: description from app.json).'),
      cta: z.string().optional().describe('Call to action on the outro, e.g. "Download on the App Store".'),
    },
    annotations: act({ destructiveHint: true, idempotentHint: true }),
  }, wrap(async ({ targetSeconds, ...settings }) => {
    if (!project.data.order.length) throw new Error('nothing captured yet; use video_capture first');
    const ops = [];
    if (Object.keys(settings).length) ops.push({ op: 'settings', ...settings });
    ops.push({ op: 'plan', targetSeconds });
    project.applyOps(ops, 'plan');
    return text(summary(project.data) + `\nStudio: ${studio.url}`);
  }));

  server.registerTool('video_timeline', {
    title: 'Show the timeline',
    description: 'Show the current timeline as compact text: settings (format, app name, theme) and each scene with id, position, source capture, duration, caption, zoom and transition. '
      + 'Call it before video_edit to get scene ids. Read-only.',
    inputSchema: {},
    annotations: READ,
  }, wrap(async () => text(summary(project.data))));

  server.registerTool('video_edit', {
    title: 'Edit the timeline',
    description: [
      'Change the timeline with one or more operations, applied in order and saved to project.json (the studio preview updates live). Returns what was done and the new timeline.',
      'Use it to refine after video_plan (captions, timing, zoom, order, theme); call video_timeline first for scene ids. If an op fails, the call returns that error and ops before it in the same call may already be applied, so check video_timeline before retrying.',
      'ops is a list of:',
      '{op:"update", scene, duration?, speed?, title?, subtitle?, transition?("slide"|"fade"|"zoom"|"rise"|"none"), side?("left"|"right": caption side for this scene in landscape; the phone glides across the frame when it changes), focus?(element label | {x,y,w,h} dp | null), zoom?(1-3), zoomTimes?([inStart,inEnd,outStart,outEnd] recording seconds, for recordings), scroll?(0-1 | false), callouts?, popouts?}',
      '{op:"move", scene, to(number|"first"|"last") | before | after} · {op:"remove", scene} (removes the scene, keeps its capture) · {op:"add", asset, at?} · {op:"drop", asset} (permanently discards a bad capture and every scene using it)',
      '{op:"settings", format?, appName?, tagline?, cta?, captionSide?("left"|"right"), sound?{sfx: bool, volume: 0-1}, theme?{accent, bg:[c1,c2]}} · {op:"plan", targetSeconds?} (rebuilds the whole timeline, like video_plan)',
      'scene = id ("s3"), 1-based position, or a screen name/route ("dashboard"). There is no undo: "remove", "drop" and "plan" discard work.',
    ].join('\n'),
    inputSchema: {
      ops: z.array(z.object({ op: z.enum(['update', 'move', 'remove', 'add', 'drop', 'settings', 'plan']).describe('Operation name; its other fields are listed in the description.') }).passthrough()).min(1)
        .describe('Operations to apply in order, e.g. [{op:"update", scene:"s2", title:"Track every rupee", zoom:1.6}].'),
    },
    annotations: act({ destructiveHint: true }),
  }, wrap(async ({ ops }) => {
    const done = project.applyOps(ops, 'agent');
    return text(done.join('; ') + '\n' + summary(project.data));
  }));

  server.registerTool('video_studio', {
    title: 'Open the studio',
    description: 'Open the local studio web page (served from this computer, nothing is uploaded) in the user\'s browser: live preview, timeline, per-scene controls, a prompt box where the user can ask for edits, and the export button. '
      + 'Changes no project data. Returns the studio URL. Then use video_wait_for_prompt to collaborate.',
    inputSchema: { open: z.boolean().optional().describe('Open it in the default browser (default true); false only returns the URL.') },
    annotations: act({ idempotentHint: true }),
  }, wrap(async ({ open }) => text('Studio: ' + (open === false ? studio.url : studio.open()))));

  server.registerTool('video_render', {
    title: 'Render the MP4',
    description: 'Export the timeline as a 1080p MP4 (with sound effects unless turned off via settings sound.sfx). Rendering happens in the studio browser tab (opened if needed) and can take a few minutes; keep the tab open. '
      + `Writes the file to ${path.join(dir, 'out')}, replacing an earlier render of the same name. Needs a planned timeline (video_plan). Returns the file path, size and length.`,
    inputSchema: {},
    annotations: act({ idempotentHint: true }),
  }, wrap(async () => {
    if (!project.data.scenes.length) throw new Error('timeline is empty; run video_plan first');
    const r = await studio.requestRender();
    return text(`Rendered ${r.file} (${(r.bytes / 1048576).toFixed(1)} MB${r.seconds ? ', ' + r.seconds.toFixed(1) + 's' : ''})`);
  }));

  server.registerTool('video_wait_for_prompt', {
    title: 'Wait for a studio request',
    description: 'Wait for the user to type an edit request in the studio prompt box that the studio could not apply by itself. Returns their words, which scene they were looking at ("this" means that scene) and the current timeline, or a timeout note. '
      + 'Apply it with video_edit, answer with video_reply, then call this again to keep collaborating. Read-only.',
    inputSchema: { timeoutSeconds: z.number().int().positive().optional().describe('How long to wait in seconds (default 600). On timeout, call again to keep waiting.') },
    annotations: READ,
  }, wrap(async ({ timeoutSeconds }) => {
    const p = await studio.waitForPrompt((timeoutSeconds || 600) * 1000);
    if (!p) return text('No request yet (timed out). Call again to keep waiting.');
    const where = p.view ? `\nThey were looking at scene #${p.view.position} ${p.view.scene} "${p.view.title}" at ${p.view.time}s of the video ("this" means that scene).` : '';
    return text(`User asked: ${p.text}${where}\n\nTimeline:\n${summary(project.data)}`);
  }));

  server.registerTool('video_reply', {
    title: 'Reply in the studio chat',
    description: 'Show a short message to the user in the studio chat panel, e.g. what you changed after a request from video_wait_for_prompt, or a question about the video. '
      + 'It appears at once and does not wait for an answer: call video_wait_for_prompt afterwards to receive the reply. It stays local to the studio (nothing is sent anywhere else) and changes no project data. Returns "Sent."',
    inputSchema: { text: z.string().describe('Message to show, one or two sentences.') },
    annotations: act(),
  }, wrap(async ({ text: t }) => { studio.say('agent', t); return text('Sent.'); }));

  await server.connect(new StdioServerTransport());
  log(`MCP server ready (v${VERSION}); project in ${dir}`);
  const shutdown = () => { hub.close(); studio.close(); process.exit(0); };
  process.stdin.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
