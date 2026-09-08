# #93 — CI's `lint (backend)` job catches a real violation, then passes after removal

Real GitHub Actions run on PR #108 (`ci/93-add-linters` -> `dev`), not a local simulation.

## Commit 1 (`71d2b6c`) — deliberately broken file added

`backend/src/deepfake_backend/_ci_lint_smoke_test_broken.py`: an unused `import os` and a
parameter named `all` shadowing the builtin.

Run: https://github.com/ledgercross-team/deepfake-final/actions/runs/34208560977
Job (`lint (backend)`): https://github.com/ledgercross-team/deepfake-final/actions/jobs/102003877526

```
$ gh pr checks 108
...
lint (backend)   fail   0   https://github.com/.../job/102003877526
python (backend, 3.11)  pass  ...   (the test job — unaffected, proving lint and tests are
                                      distinguishable checks, per #93's acceptance criteria)
...
```

Job log excerpt:

```
##[group]Run uv run ruff check .
F401 [*] `os` imported but unused
 --> src/deepfake_backend/_ci_lint_smoke_test_broken.py:3:8
  |
1 | from __future__ import annotations
2 |
3 | import os
  |        ^^
help: Remove unused import: `os`

A002 Function argument `all` is shadowing a Python builtin
 --> src/deepfake_backend/_ci_lint_smoke_test_broken.py:6:12
  |
6 | def broken(all: bool) -> int:
  |            ^^^
7 |     if all:
8 |         return 1
  |

Found 2 errors.
[*] 1 fixable with the `--fix` option.
##[error]Process completed with exit code 1.
```

## Commit 2 (`3ad0f1d`) — revert

`git rm backend/src/deepfake_backend/_ci_lint_smoke_test_broken.py`, pushed.

Run: https://github.com/ledgercross-team/deepfake-final/actions/runs/34208705978
Job (`lint (backend)`): https://github.com/ledgercross-team/deepfake-final/actions/jobs/102004370234

```
$ gh pr checks 108
...
lint (backend)   pass   ...
```

Job log excerpt:

```
##[group]Run uv run ruff check .
All checks passed!
##[group]Run uv run mypy src
Success: no issues found in 32 source files
```

CI's lint job fails on a real violation and passes again once it's removed, and it is a
distinct, separately-named check from the test jobs (`python (backend, 3.11)`, etc.), which
never went red in either run.
