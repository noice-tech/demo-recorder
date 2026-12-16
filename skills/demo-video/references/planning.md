# Planning

Write a version 1 `plan.json` with durable `target` recipes: from exploration, or, for a quick proof of a flow you already know, from the labels its source and tests render. Never use an observation `ref` in a plan. Keep capture direction in the plan and styling in an optional `presentation.json`. The agent supplies editorial reasoning; Demo Recorder supplies validation, verification, and execution.

Put both files in the project folder (`--project DIR`): `DIR/plan.json` and, when you need styling, `DIR/presentation.json`. Without it the video uses a 16:9 canvas, the dark browser frame, and no zoom.

## plan.json

```json
{
  "version": 1,
  "name": "site-overview",
  "goal": "Introduce the site and show its examples and pricing",
  "target": { "baseUrl": "https://example.com" },
  "viewport": { "width": 1440, "height": 900 },
  "steps": [
    { "type": "hold", "durationMs": 1200 },
    {
      "type": "click",
      "target": { "role": "link", "name": "Examples" },
      "purpose": "show representative work",
      "expect": {
        "url": "/examples",
        "visible": { "role": "heading", "name": "Examples" },
        "timeoutMs": 5000
      }
    },
    { "type": "hold", "durationMs": 1800 }
  ]
}
```

`target` at the plan root is the app entry point (`baseUrl`), plus `allowedOrigins` when the story navigates to other origins, such as `["https://shop.example.com"]`. The boundary blocks direct unapproved top-level navigation, not all redirects. Rehearsal and recording open `baseUrl` before step 1, so start there without reloading it. `target` inside a step is the durable element recipe. They are different fields with the same name; read them by position.

A step target uses `role`, `name`, and/or `selector`, optionally narrowed by `within`. Prefer `role` plus accessible `name`, copied from exploration or from the rendered labels you know: names match exactly, so `"Create"` does not match a button named `"Create project"`. When the same control appears more than once, exploration narrows it to its nearest named container; narrow a target you write yourself the same way:

```json
{ "role": "button", "name": "Choose plan", "within": { "role": "region", "name": "Pro plan" } }
```

To be recordable a target must resolve to exactly one element, in the page or any of its iframes; the tool refuses to pick the first of several matches. A target that is not there yet is waited for up to 5 seconds, so a late cookie banner needs no long hold; one that never appears fails and names the closest matches. Target a custom radio or checkbox by its role and name, such as `{ "role": "radio", "name": "Night Sky" }`, even when its label covers it: the click goes through the label as a person's would. Use `selector` only when no role and name fit; it counts only visible elements.

Step types are `navigate`, `click`, `fill`, `press`, `select`, `scroll`, and `hold`:

| type       | fields                                             |
| ---------- | -------------------------------------------------- |
| `navigate` | `url`                                              |
| `click`    | `target`                                           |
| `fill`     | `target`, `value`                                  |
| `press`    | `key`, optional `target`                           |
| `select`   | `target`, `value`                                  |
| `scroll`   | `to` (a target), or `deltaY` and optional `deltaX` |
| `hold`     | `durationMs`                                       |

Every step may add `purpose` (a note for reviewers) and `expect`. Keep holds purposeful and usually between 800–2000ms. A showcase usually needs roughly 8–18 steps, a quick proof 3–7. The plan is a directed story, not an exploration transcript.

### expect

A step may carry `expect` with `url`, `visible`, and `timeoutMs`. All conditions must hold after the step or the step fails; there are no separate wait or assert step types. `url` is matched as a substring of the current URL. `visible` passes once the first element matching its target is visible; it does not compare before and after, and it cannot tell whether the video makes that element readable. Point it at something the action produces, such as a dialog, heading, or named row that was not there before, never at a container that was already on the page. A `name` without `role` matches visible text loosely (case-insensitive substring), so prefer role plus exact name for a result. Verification runs the plan in a fresh browser and checks every `expect`.

### Human-performance standard

Treat the recording as if a practiced human presenter is operating the browser:

- Use `navigate` only to establish the initial page. A story route change must be a visible `click` on the link, card, tab, or button a person would use, followed by an `expect` on the destination. Mid-story direct navigation is a page teleport and is not acceptable in a finished demo.
- Do not convert a difficult or ambiguous link into `navigate`. Scroll, or dismiss overlays the user has not asked you to keep, to expose it, derive a unique durable target from evidence, and rehearse the click. If it cannot be made reliable, simplify the story instead of hiding the transition.
- Let a page settle before the first interaction. Use varied, purposeful pauses: roughly 600–1200ms before an ordinary decision, 800–1600ms after a meaningful state change, and 1800–3000ms for a final result or price reveal.
- Click steps already use curved minimum-jerk cursor motion. `move` is not a step type; long holds provide the visible moment of consideration.
- Scroll to what the story shows next with `{ "type": "scroll", "to": { "role": "heading", "name": "Reviews" } }` instead of tuning pixel distances. It scrolls in readable segments, measures again as lazy content loads, and stops with the target near the top. Use `deltaY` only for a scroll with no landmark. Pause after a long scroll and avoid reversing direction without a narrative reason.
- On inspection, reject captures with blank route flashes, cursorless route changes, abrupt jumps, rushed reveals, or mechanical equal-tempo actions.

### Quick proof

A quick proof shows one observable claim in a flow you already know: what a person does, and the result they see.

- Start on the page a person would be on just before the action, not on the finished state. Use it as `baseUrl` and start with an orientation hold; every story page change is a visible click.
- Use usually 1–3 meaningful interactions, with about a second of orientation before the first and about 2 seconds on the readable result.
- Check the claim with `expect.visible` on the named result. A URL alone, or an element already on the page, does not prove it.
- Aim for 8–15 seconds unless the user asks otherwise. Shorter is fine: never pad with holds, and add no tour, detour, or flourish.
- Skip `presentation.json` and stay wide unless the result is unreadable at full frame.

```json
{
  "version": 1,
  "name": "shortcuts-proof",
  "goal": "Prove the new Keyboard shortcuts button opens the shortcut reference",
  "target": { "baseUrl": "http://localhost:3000/editor" },
  "viewport": { "width": 1440, "height": 900 },
  "steps": [
    { "type": "hold", "durationMs": 1000 },
    {
      "type": "click",
      "target": { "role": "button", "name": "Keyboard shortcuts" },
      "purpose": "the change under test",
      "expect": { "visible": { "role": "dialog", "name": "Shortcut reference" } }
    },
    { "type": "hold", "durationMs": 2200 }
  ]
}
```

Take each name from what the browser exposes: a button's visible text or `aria-label`, or the heading that labels a dialog or region. When source does not settle the accessible name, look at the page once (`explore start`, read the returned outline, `explore finish`) instead of rehearsing guesses.

### Local and authenticated targets

This build does not manage an app process; start the app yourself and use its URL. If login is required, save state with `auth start` / `auth save`; when you explore, pass it with `explore start --storage-state DIR/auth-state.json`. The plan itself has no auth field. Pass the same `--storage-state DIR/auth-state.json` to `plan rehearse` and `record`; attaching to logged-in Chrome does not authenticate those launched browsers.

## presentation.json

Styling is a separate, optional file so it can change without re-recording. Effects anchor to plan steps, never to absolute time.

```json
{
  "version": 1,
  "canvas": { "aspectRatio": "1:1", "padding": 72, "background": "mist" },
  "trim": { "from": { "anchor": "start" }, "to": { "anchor": "end" } },
  "browserFrame": { "theme": "light" }
}
```

`canvas` controls final framing without changing the immutable recording. `aspectRatio` accepts `16:9`, `1:1`, `9:16`, `source`, or another positive `WIDTH:HEIGHT` ratio; alternatively use explicit `width` and `height`. `padding` is the pixel distance between the canvas edge and the browser frame. `paddingMode` is `minimum` by default; use `exact` only with a capture viewport matched to the available content rectangle. `background` is a preset name (`midnight`, `ocean`, `aurora`, `prism`, `daybreak`, `tahoe`, `mist`), a `#RRGGBB` color, or `{ "type": "preset", "name": "mist" }`. The browser frame is always drawn; `browserFrame.theme` is `light` or `dark`, the default.

A step zoom uses `step`; a range uses `fromStep` and `toStep`. `leadMs` starts the effect before the anchor and `holdMs` keeps it after. `trim` uses `from` and `to` anchors (`{ "step": n, "offsetMs": ms }` or `{ "anchor": "start" | "end" }`). Zooms must not overlap. Because everything is anchored to steps, a re-record still frames the right actions. Anchor steps that act: a `hold` records no events, so it cannot anchor a zoom or trim, and `plan rehearse` and `record` reject such anchors before a browser starts. An anchor that cannot be resolved from the recording fails the render instead of silently shifting.

### Framing: wide or focused

Without `zooms` the whole video stays wide, and zero zooms is a valid edit. Decide per moment while planning; there is no quota. A zoom centers on its first anchor step's click (or cursor, or the middle of the viewport), not on the checked result, and keeps that framing for its whole window.

Consider a gentle step zoom (`scale` about 1.3–1.6) only for a small, meaningful detail next to that interaction that stays in place while zoomed and would otherwise be hard to read. Stay wide for large headings and heroes, menus and page navigation, scrolling, quick repeated clicks, and any result that appears away from the click. A quick proof stays wide unless its result is unreadable at full frame. End the zoom before the next action by keeping `holdMs` shorter than the hold after the anchor step.

For contrast: a small "Copy link" button that turns into "Copied" under the cursor can earn a zoom on its click step; a "Sort by price" click that reorders a whole grid, or a click whose confirmation appears in the opposite corner, stays wide. If step 5 is that Copy link click, followed by a 1600ms hold:

```json
{ "version": 1, "zooms": [{ "step": 5, "leadMs": 500, "holdMs": 1200, "scale": 1.5 }] }
```

Canvas-only changes can be rerendered without recapturing:

```bash
node "$DR_CLI" render --project DIR --overwrite --aspect-ratio 1:1 --padding 72
```

## Verify before capture

```bash
node "$DR_CLI" plan rehearse --project DIR --json
```

`plan rehearse` validates the plan and any `presentation.json` anchors, runs the plan in a fresh browser, and checks every `expect`. On failure it writes `DIR/rehearsal-report.json` and, when the page can still be read, `DIR/evidence/step-N.png|yml`. The error names the cause: what covers or disables a control, or, for a failed `expect`, whether a navigation started, was answered, finished, or was blocked by the recording boundary. Repair only the failing area and rerun; after two failures of the same step for the same reason, stop and report instead. Require `ok: true` and `captureReady: true` before capture. Rehearsal caps each hold at 250 ms, so it takes seconds, not the video's length; `record` plays holds in full and checks every `expect` again. Approval is bound to the parsed plan contents: edits require a new rehearsal, while unchanged reruns reuse approval. Changing only hold durations or styling keeps approval, so tune pacing without rehearsing again. A `record` that fails at a step writes `DIR/record-report.json` and the same evidence files.

Choose the plan `viewport` before exploring or drafting a plan when the user requests a particular browser size or responsive layout. The default is 1440×900. When you explore, pass the same value with `--viewport WIDTHxHEIGHT`. Changing the viewport after gathering targets means checking them again, because responsive controls may change.
