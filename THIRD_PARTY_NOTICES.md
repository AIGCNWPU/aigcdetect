# Third-party notices

## Novel quality editing rules

The novel repetition/padding diagnostics and quality-editing prompt adapt ideas
and instructions from the following MIT-licensed skills:

- **Calliope-Editor/writing-skills — line-editor**
  - Copyright (c) 2026 Rhymenoceros s. r. o. (Calliope)
  - Revision: `2fad031982cbbcb00c4da14c2fc9712d2daa78da`
  - [Upstream skill](https://github.com/Calliope-Editor/writing-skills/blob/2fad031982cbbcb00c4da14c2fc9712d2daa78da/skills/editorial/line-editor/SKILL.md)
  - [Full MIT license](third_party/novel-editing/calliope-writing-skills/LICENSE)
- **tance-mang/chinese-webnovel-skills — review**
  - Copyright (c) 2026 tance-mang
  - Revision: `7e797ec9d4fcdd240db1039da8bea77beb86b5df`
  - [Upstream skill](https://github.com/tance-mang/chinese-webnovel-skills/blob/7e797ec9d4fcdd240db1039da8bea77beb86b5df/skills/review/SKILL.md)
  - [Full MIT license](third_party/novel-editing/chinese-webnovel-skills/LICENSE)

Unmodified upstream skill texts, full licenses, source revisions and SHA-256
checksums are retained in [third_party/novel-editing](third_party/novel-editing).
The application-specific Chinese rules are in
[quality-editor-rules.js](src/modules/text/quality-editor-rules.js).

The upstream Calliope skill provides diagnosis and editing directions rather
than replacement prose. This application's separate, original quality-rewrite
step turns validated findings into optional replacement/deletion proposals.
It is not represented as functionality supplied by the upstream skill.
Chinese webnovel guidance is adapted to the author's genre and voice; platform
engagement estimates and rigid beat/density thresholds are not used as quality
scores. Model API services and user-supplied manuscripts retain their own terms.

Keep this notice and the full license files with redistributed source or MCP
packages. No attribution badge or disclosure in the interactive UI is required
by these MIT license texts. The licensed rules run only on the server.
