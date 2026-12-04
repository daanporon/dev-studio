---
description: Start a self-review round now — a squad that looks back at the week and asks which fixes to do
argument-hint: [<project>]   (run in the Studio)
allowed-tools: Bash
---
Start a self-review round for this project (your own label, or `$ARGUMENTS`):

```
~/.dev-studio/bin/ds review start <project> --wait 60
```

It needs Self-review switched on for the project (Settings → Self-review; off by default). It is refused
at once while another round of the same kind is still undecided (its direction question is not
answered), and the refusal names that squad: show it to the operator. Otherwise the loop starts a
`self-review-<date>` squad in investigate mode; the result names it. Report the squad name, or the
refusal. Never start one from a squad role.
