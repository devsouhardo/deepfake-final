# #93 -- proof the new lint/type tooling actually catches violations

Each workspace below gets a deliberately broken file added (unused import + a shadowed builtin, or a bad type), the exact Verify command is run and shown failing, the file is deleted, and the same command is shown passing again.


## common

Added `common/src/deepfake_common/_lint_smoke_test_broken.py` (unused `import os`, a parameter named `all` shadowing the builtin, and a function declared `-> int` that returns a `str`):

```
$ cd common && uv run ruff check .
F401 [*] `os` imported but unused
 --> src/deepfake_common/_lint_smoke_test_broken.py:3:8
  |
1 | from __future__ import annotations
2 |
3 | import os
  |        ^^
help: Remove unused import: `os`
  |
2 |
  - import os
3 |
  |

A002 Function argument `all` is shadowing a Python builtin
 --> src/deepfake_common/_lint_smoke_test_broken.py:6:16
  |
6 | def get_things(all: bool) -> int:
  |                ^^^
7 |     if all:
8 |         return 1
  |

Found 2 errors.
[*] 1 fixable with the `--fix` option.

$ cd common && uv run mypy src
src/deepfake_common/_lint_smoke_test_broken.py:13: error: Incompatible return value type (got "str", expected "int")  [return-value]
Found 1 error in 1 file (checked 4 source files)
```

After deleting the broken file, the same commands pass again:

```
$ cd common && uv run ruff check .
All checks passed!

$ cd common && uv run mypy src
Success: no issues found in 3 source files
```

## agent

Added `agent/src/deepfake_grid_analyzer/_lint_smoke_test_broken.py` (unused `import os`, a parameter named `all` shadowing the builtin, and a function declared `-> int` that returns a `str`):

```
$ cd agent && uv run ruff check .
F401 [*] `os` imported but unused
 --> src/deepfake_grid_analyzer/_lint_smoke_test_broken.py:3:8
  |
1 | from __future__ import annotations
2 |
3 | import os
  |        ^^
help: Remove unused import: `os`
  |
2 |
  - import os
3 |
  |

A002 Function argument `all` is shadowing a Python builtin
 --> src/deepfake_grid_analyzer/_lint_smoke_test_broken.py:6:16
  |
6 | def get_things(all: bool) -> int:
  |                ^^^
7 |     if all:
8 |         return 1
  |

Found 2 errors.
[*] 1 fixable with the `--fix` option.

$ cd agent && uv run mypy src
src/deepfake_grid_analyzer/_lint_smoke_test_broken.py:13: error: Incompatible return value type (got "str", expected "int")  [return-value]
Found 1 error in 1 file (checked 14 source files)
```

After deleting the broken file, the same commands pass again:

```
$ cd agent && uv run ruff check .
All checks passed!

$ cd agent && uv run mypy src
Success: no issues found in 13 source files
```

## backend

Added `backend/src/deepfake_backend/_lint_smoke_test_broken.py` (unused `import os`, a parameter named `all` shadowing the builtin, and a function declared `-> int` that returns a `str`):

```
$ cd backend && uv run ruff check .
F401 [*] `os` imported but unused
 --> src/deepfake_backend/_lint_smoke_test_broken.py:3:8
  |
1 | from __future__ import annotations
2 |
3 | import os
  |        ^^
help: Remove unused import: `os`
  |
2 |
  - import os
3 |
  |

A002 Function argument `all` is shadowing a Python builtin
 --> src/deepfake_backend/_lint_smoke_test_broken.py:6:16
  |
6 | def get_things(all: bool) -> int:
  |                ^^^
7 |     if all:
8 |         return 1
  |

Found 2 errors.
[*] 1 fixable with the `--fix` option.

$ cd backend && uv run mypy src
src/deepfake_backend/_lint_smoke_test_broken.py:13: error: Incompatible return value type (got "str", expected "int")  [return-value]
Found 1 error in 1 file (checked 33 source files)
```

After deleting the broken file, the same commands pass again:

```
$ cd backend && uv run ruff check .
All checks passed!

$ cd backend && uv run mypy src
Success: no issues found in 32 source files
```

## extension

Added `extension/src/_lint_smoke_test_broken.ts` (an unused top-level const):

```
$ cd extension && pnpm lint

> odin-extension@0.1.0 lint /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> eslint .


/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/src/_lint_smoke_test_broken.ts
  3:7  error  'unusedImportButThisIsAValue' is assigned a value but never used. Allowed unused vars must match /^_/u  @typescript-eslint/no-unused-vars

/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/src/entrypoints/sidepanel/App.tsx
  251:6  warning  React Hook useEffect has a missing dependency: 'history'. Either include it or remove the dependency array  react-hooks/exhaustive-deps

✖ 2 problems (1 error, 1 warning)

 ELIFECYCLE  Command failed with exit code 1.
```

After deleting the broken file, the same command passes again:

```
$ cd extension && pnpm lint

> odin-extension@0.1.0 lint /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> eslint .


/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/src/entrypoints/sidepanel/App.tsx
  251:6  warning  React Hook useEffect has a missing dependency: 'history'. Either include it or remove the dependency array  react-hooks/exhaustive-deps

✖ 1 problem (0 errors, 1 warning)

```

## landing

Added `landing/src/_lint_smoke_test_broken.ts` (an unused top-level const):

```
$ cd landing && pnpm lint

> odin-landing@0.1.0 lint /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/landing
> eslint .


/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/landing/src/_lint_smoke_test_broken.ts
  3:7  error  'unusedImportButThisIsAValue' is assigned a value but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (1 error, 0 warnings)

 ELIFECYCLE  Command failed with exit code 1.
```

After deleting the broken file, the same command passes again:

```
$ cd landing && pnpm lint

> odin-landing@0.1.0 lint /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/landing
> eslint .

```
