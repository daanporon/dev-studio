---
name: dev-studio board
description: The operator's one screen over every squad, its questions and its settings.
colors:
  bg: "#0f1115"
  panel: "#151920"
  panel2: "#1a1f27"
  line: "#262c36"
  fg: "#e7e9ee"
  mut: "#9aa2b0"
  dim: "#818998"
  amber: "#f2b53d"
  amber-bg: "#2a2112"
  red: "#f0675b"
  red-bg: "#2b1716"
  blue: "#6ea8fe"
  blue-bg: "#14223a"
  green: "#4cc38a"
  green-bg: "#122a1f"
  purple: "#b99cff"
typography:
  body:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    lineHeight: 1.45
  title:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
  small:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
  label:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
  micro:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "11px"
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "12px"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "22px"
components:
  button:
    backgroundColor: "{colors.panel2}"
    textColor: "{colors.fg}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
  button-primary:
    backgroundColor: "{colors.amber}"
    textColor: "#1a1405"
    rounded: "{rounded.md}"
    padding: "6px 12px"
  chip:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.fg}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  settings-frame:
    width: "1000px"
  setting-row:
    padding: "12px 0"
  scope-warn:
    backgroundColor: "{colors.amber-bg}"
    textColor: "{colors.fg}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  pane-tab:
    textColor: "{colors.mut}"
    padding: "6px 12px"
---

# Design System: dev-studio board

Written by `/impeccable document` (scan mode) as a delegated run: the tokens come from the `:root` block and the
component CSS in `web/board.html`; the qualitative lines come from the plan brief recorded in `PRODUCT.md`, not
from questions. Update it when the board's look changes, in the same PR.

## Overview

**Creative North Star: "The Control Room"**

The board sits open for hours beside terminals, so it is dark, dense and calm. Nothing on it is decoration: a
color means a state, a line separates two things, and a value says where it came from. The operator scans it,
acts and goes back to work, so familiar controls in their familiar places beat novelty.

It is not a marketing page and not a dashboard of charts. There are no hero areas, gradients, shadows-as-style or
illustrations.

**Key Characteristics:**
- Dark neutral surfaces in three close steps, separated by 1px lines rather than shadows.
- Color is reserved for state: amber for "needs you" or "changed", red for failure, green for healthy, lavender
  for merged, blue for links, focus and the current tab.
- Plex Sans for words, Plex Mono for keys, ids, counts and commands.
- Small, even type (12–15px); weight and color carry the hierarchy, not size.

## Colors

A near-black neutral ramp with four signal colors, each with a dark tinted background for a filled badge or banner.

### Primary
- **Signal Amber** (#f2b53d): the one accent. A primary button, a changed or overridden value, a warning that a
  change reaches further than it looks (`.scope-warn`, on Amber Wash #2a2112).

### Neutral
- **Night** (#0f1115): the page and input backgrounds.
- **Panel** (#151920) and **Raised Panel** (#1a1f27): cards, the Settings bar, buttons and the current menu item.
- **Rule** (#262c36): every border and divider.
- **Ink** (#e7e9ee): body text. **Muted** (#9aa2b0): secondary text, meanings, status lines. **Dim** (#818998):
  the least important text on the board, the chat and Settings. Both pass 4.5:1 on Night, Panel and Raised Panel
  (Dim 5.4, 5.0 and 4.7; Muted 7.4, 6.9 and 6.4). On Rule (#262c36) Dim is only 4.0:1, so text on a Rule-coloured
  badge or bar is Muted or Ink.
- **No fading text.** Text is never dimmed with `opacity`: a quieter state (a held row, an ended message, an empty
  Flow column) takes Muted or Dim. Only disabled controls fade.

### Signals
- **Alarm Red** (#f0675b on #2b1716): failure, a bad value, the Danger zone.
- **Link Blue** (#6ea8fe on #14223a): links, focus rings, the current tab's underline.
- **Healthy Green** (#4cc38a on #122a1f): a passing check, a saved value.
- **Lavender** (#b99cff): merged (a merged PR's dot, chip and status).

**The Color Means State Rule.** A color is never used for emphasis alone. If the thing is not in that state, it is
Ink, Muted or Dim.

## Typography

**Body Font:** IBM Plex Sans (with ui-sans-serif, system-ui). **Mono Font:** IBM Plex Mono (with ui-monospace,
Menlo, Consolas). No web fonts load at run time; the stacks fall back to the system.

### Hierarchy
- **Title** (600, 15px): a page or pane title (`.set-title`), a section `h2`, a `summary`.
- **Body** (400, 14px, line-height 1.45): the page default; a setting's title (600).
- **Small** (400, 13px): menu items, tabs, notes, the scope warning.
- **Label** (400, 12px): status lines, menu headings, counts beside a title; meanings are 12.5px, at most 70ch.
- **Micro** (11px): tab counts, badges, the scope pill, column heads. **11px is the floor:** no text is smaller,
  in the stylesheet or in an inline style. A hint or note that reads as a sentence is at least 12px.
- **Mono** (11–12px): setting keys (11.5px Muted), ids, counts, commands and values a terminal would show.

## Layout

The board's page column is at most 1440px with 24px/32px padding. Spacing steps are 4, 8, 12, 16 and 22px (22px
between page sections).

**Settings** is a full-screen layer: a 232px menu on the left, and on the right a top bar (title, count, search,
×), the pane body, and the save bar at the bottom. Below 900px the menu becomes a drawer behind ☰. At 600px and
below, inputs are 16px and every control and menu item is at least 44px high.

### Settings frame

Every pane sits in one column, `.set-col`, **at most 1000px wide and centered** in the space right of the menu.
There is no wide or table variant: Roles and Accounts fit it beside the 232px menu at 1280px. Inside the column,
from the top:

1. **Tabs** (`.pane-tabs`), only on a category that has both project and host keys: **Project** and **Host**,
   each with its count (`.pane-n`). The current tab is Ink with a 2px Link Blue underline.
2. **Pane head** (`.pane-head`): the scope line (`.pane-scope`, 12px Muted), then an optional intro.
3. On a Host tab, the **scope warning** (below), directly above the controls it guards.
4. The pane's rows or content. An empty pane says so in `.pane-empty`: what is missing, then how to add it.

**Scope words.** The scope line reads **"This project: <name>"** for a project pane and **"This host: every
project"** for a host pane (Accounts, Hosts, MCP, a Host tab). Use those words, not "global" or "shared".

**The Scope Warning Rule.** A control that changes every project on a host has one `.scope-warn` line directly
above it: "A change here applies to every project on <host>". On a Host tab with more than one host, <host> is the
host picker, so the choice and its reach read as one sentence. The page header never repeats it.

## Elevation & Depth

Flat. Depth comes from the three neutral steps (Night, Panel, Raised Panel) and 1px Rule borders. The only overlay
treatment is the drawer's dim layer (rgba(0,0,0,.6)) below 900px.

## Shapes

Small, even corners: 6px on buttons, inputs, cards and banners; 8px on larger panels and popups; 4px on small badges; a full pill (999px) on chips
and the scope badge. Borders are 1px Rule; a state border (red on a bad input, amber on an override) replaces the
color, never the width. A 3px left border marks a card's state where a whole card needs one.

## Components

### Buttons
Quiet by default. `.btn` is Raised Panel with a Rule border, 6px corners and 6px/12px padding; its hover lightens the
border (#3a4458). `.btn.pri` is Signal Amber with dark text (#1a1405), 600 weight, for the one action that commits.
`.btn.sm` is 3px/9px at 12px. Disabled buttons are 50% opacity.
A popup has at most one `.btn.pri`. In its footer (`.qfoot`) Cancel is `.pf-cancel` (no fill, Muted text) on the left and
the main button is on the right; a popup that removes, cancels, revokes or dismisses keeps a plain or red main button.

### Chips
Pills (999px) on Panel with a Rule border, 12–13px text: filters and small toggles. A chip that is on is #283040
with a #3a4458 border.

### Inputs
Raised Panel background, Rule border, 6px corners, inherited font, a Link Blue focus outline; 16px and at least 44px
high at phone width. Every popup with a form uses one style, taken from Go AFK: a label is `.pf-field` (text above its
control) and every text box, select, radio and checkbox is `.pf-in`. A bad value turns its border Alarm Red with the
error in 12px red text below.

### Icons
One set of line icons, from Lucide (ISC; a few derived from Feather, MIT), drawn as 24px SVG paths with a 2px round
stroke in the text's own colour: `ICONS` in `web/board.html`. `icon(key)` draws one at 1em beside its text;
`setIcon(key)` draws the 16px Settings menu icons from the same map. Interface icons are never emoji. Plain
characters stay as they are: ✕, ✓, ›, ★, ⋯, ▾ and the arrows. An icon is hidden from screen readers when text beside
it says the same thing; an icon-only button carries an `aria-label`, and an icon that alone says a state (a squad
that tests, a critical swap) gets a label of its own. A new icon is added to `ICONS` from the same set, with its
licence note kept above the map.

### Robot faces
Each role's robot (`ROBOT` in `web/board.html`) keeps its colour and hat in every state; the face says the state.
**Waiting** (the turn is over, its own job or its PR's checks still run): each eye is an open ring that turns once in
2s (`.rb-hoop`, transform only, still with reduced motion or a hidden window), with the small smile and no tool or
badge. Words always go with it: a wait is never said by the face alone.

### Navigation
The Settings menu (`.set-nav`): plain 13px Muted items with a 16px line icon, 34px high (44px in the drawer); the
current one is Raised Panel and Ink at 500 weight. Menu headings (`.set-head`, 12px Muted) group it into
**Settings**, **Squads** and **System**; the Danger zone sits at the foot in Alarm Red. Focus is a 2px Link Blue
ring inset by 2px. Pane tabs (`.pane-tab`) are a `tablist`: arrow keys, Home and End move between them.

### Setting row

The one way a setting is shown (`.srow`, `SettingRow` in `web/board.html`), in a page and in search results alike.
Rows stack in a `.srows` list, separated by 1px Rule lines with 12px padding above and below.

- **Left, the info:** the title (14px, 600; the setting's readable name), the key under it (11.5px Muted mono, regular weight), then
  the meaning (12.5px Muted, at most 70ch). A host key found by search carries a scope pill (`.srow-scope`).
- **Right, the side** (`minmax(220px, 40%)`, 28px gap): the control (`.srow-ctl`: an input 12em wide, a number
  8em, a select, a checkbox or a set of checkboxes), then one **status line** (`.srow-status`, 12px Muted).
- **The status line** says where the value comes from and only when it is not the default: "override" (Signal
  Amber, 600) or "env — set by env var DS_LIMIT_…", then who changed it and when, then **Undo** and **Reset**.
  A default row has no status line.
- **A read-only value** shows the value, and under it, on its own line, the command that sets it.
- **A title** is the key in words, with acronyms in capitals (RAM, PSI, TTL, PR, CI) and `_n` as "count".
- **A long group** is split under sub-headings (`.srows-sub`); search results show the same ones.
- **A block row** (`.srow.block`) gives a large control the full width under the info: the working hours form,
  the self-review picker.
- At 600px and below the side drops under the info and controls fill the row.

### Scope warning
Amber Wash with a faint amber border (#f2b53d55), 6px corners, 8px/12px padding, 13px Ink text; a select inside
it is a normal input. See the Scope Warning Rule.

## Do's and Don'ts

### Do:
- **Do** show every setting as a Setting row, with its readable title, key, meaning, control and one status line.
- **Do** put every Settings pane in the 1000px `.set-col` frame with a pane head that names its scope.
- **Do** use the scope words "This project: <name>" and "This host: every project".
- **Do** keep touch targets at least 44px and inputs 16px at phone width.
- **Do** keep a visible 2px Link Blue focus ring on every control.
- **Do** keep text a reader needs at Muted or brighter and at least 11px, badges included, on the board, in the
  chat and in Settings.
- **Do** draw an interface icon with `icon()` from `ICONS`; never type an emoji for one.
- **Do** style every select and input; a browser-default control does not belong on Night.
- **Do** make a row that opens something on a click reachable with Tab and operable with Enter and Space (`rowKey` in `web/board.html`); a key pressed on a control inside the row stays with that control.
- **Do** use made-up names in fixtures and screenshots (the repo is public).

### Don't:
- **Don't** show project and host keys on the same page; a category with both gets Project and Host tabs.
- **Don't** add a wide or table variant to the Settings frame.
- **Don't** use color for emphasis alone, or add shadows, gradients or decorative imagery. One exception, chosen by the operator: a faint rainbow behind the focus squad's row in the Squads table (11% opacity over the row's own background, no bright edges). The only other exceptions, chosen by the operator and each tied to a real event: one shimmer through a squad's progress bar when a PR of it merges, one confetti burst from a squad's row when it finishes, and a small sky (sun or moon) on the line that says nothing needs you, and the Studio robot's happy spin when you tap him to ask a question (his dots race and his glow flashes for a second; the happy face stays while the box is open). All stand still or stay away with reduced motion. Also chosen by the operator: a small robot per role in place of the state dot in the chat tabs, the chat's squad list, an opened squad's Crew list and the chat's member box, each role in its own colour (the Studio white, Lead blue, Thinker purple, Builder orange, Reviewer teal, Tester green, Researcher pink). The colour says who it is; the state is in the face, the mark and the tooltip. A paused robot is switched off: grey and dim, no face or mark, two upright lines on its dark screen. Only a working robot moves about, each role in its own way with what it wears or holds (the Lead marches, the Thinker's bulb lights up, the Builder hammers, the Reviewer moves the glass from eye to eye, the Tester shakes the flask, the Researcher leans left and right), with `transform` and `opacity` only; with reduced motion it holds a still pose without rays, spark or bubbles. The Studio robot is the centre: a round white core with the crew's screen and face, no feet, hat or body, six small dots in the crew colours on a flat ring below his middle (the squads), and a soft halo in his own white behind him; he is the only robot that glows. While he is live he floats softly, the halo breathes, growing and shrinking and getting brighter and dimmer (3.2 s a breath) and the dots circle him (9 s); paused or stopped he is switched off like the crew: grey, no halo, the dots grey and standing still. Two moments are his, each tied to a real event: a small gold spark beside him while the corner says `I am on it` after a question was sent (never after a refused one), and the answer note held up while an answer is unread, with one hop in the corner when `I have an answer for you` first shows for a new answer (not for answers the page loaded with, not twice for one answer). With reduced motion he holds still with the dots in their ring and the glow shown but not breathing; the spark and the note still show, without moving. The same robot stands under the newest message of a chat (40px, its state in words beside it) and, larger (72px), in an empty chat; never beside a message.
- **Don't** fade text with `opacity`; use Muted or Dim.
- **Don't** repeat the scope warning in the header, or show it anywhere but directly above the controls it guards.
