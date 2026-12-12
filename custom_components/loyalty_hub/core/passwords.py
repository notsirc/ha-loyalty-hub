"""Password rule of the backups (ARCHITETTURA §21.10 B). Same rule in frontend/src/password.ts."""

from __future__ import annotations

from typing import Any

from .errors import ValidationError

ERR_WEAK_PASSWORD = "weak_password"
MIN_PASSWORD_LEN = 8
MAX_PASSWORD_LEN = 256

# Compared without capitals. Kept equal to OBVIOUS in frontend/src/password.ts (tested).
OBVIOUS = frozenset(
    """
    password password1 password12 password123 password! passw0rd p@ssword p@ssw0rd
    qwertyui qwertyuiop qwerty12 qwerty123 qwerty1234 1q2w3e4r 1qaz2wsx asdfghjk asdfghjkl zxcvbnm1
    abcdefgh abcdefghi abcd1234 abc12345 aaaaaaaa iloveyou iloveyou1 sunshine princess
    football baseball superman batman123 welcome1 welcome123 letmein1 trustno1 changeme
    admin123 admin1234 administrator homeassistant home-assistant loyaltyhub loyalty-hub loyaltyhub1
    loyalty1 tessere1 ciaociao ciao1234 juventus juventus1 francesco alessandro giuseppe
    """.split()
)


def check_password(password: Any) -> str:
    """The password if it is good enough, else ValidationError `weak_password`."""
    if (
        not isinstance(password, str)
        or not MIN_PASSWORD_LEN <= len(password) <= MAX_PASSWORD_LEN
        or not password.strip()
        or password.isdigit()
        or password.lower() in OBVIOUS
    ):
        raise ValidationError(
            "weak password: at least 8 characters, not only digits, not an obvious one",
            ERR_WEAK_PASSWORD,
        )
    return password
