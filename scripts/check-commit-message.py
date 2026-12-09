#!/usr/bin/env python3
"""Check the project's commit subject convention without printing message content."""
from pathlib import Path
import re
import sys

lines = Path(sys.argv[1]).read_text().splitlines() if len(sys.argv) == 2 else []
subject = lines[0] if lines else ''
match = re.fullmatch(r'[a-z]+\([a-z0-9][a-z0-9._/-]*\): (.+)\.', subject)
if not match or not match[1][0].isupper() or subject != subject.strip():
    raise SystemExit('Use type(scope): Capitalized description. Example: feat(portal): Add workspace budgets.')
