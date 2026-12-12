// §21.10 B: password rule of the backups. Pure, same rule as core/passwords.py (the server checks again).
const MIN_PASSWORD_LEN = 8;
const GREAT_PASSWORD_LEN = 12;
const MAX_PASSWORD_LEN = 256;

/** Compared without capitals. Kept equal to OBVIOUS in core/passwords.py (tested). */
const OBVIOUS = new Set(`
  1q2w3e4r 1qaz2wsx aaaaaaaa abc12345 abcd1234 abcdefgh abcdefghi admin123 admin1234 administrator
  alessandro asdfghjk asdfghjkl baseball batman123 changeme ciao1234 ciaociao football francesco
  giuseppe home-assistant homeassistant iloveyou iloveyou1 juventus juventus1 letmein1 loyalty-hub
  loyalty1 loyaltyhub loyaltyhub1 p@ssw0rd p@ssword passw0rd password password! password1 password12
  password123 princess qwerty12 qwerty123 qwerty1234 qwertyui qwertyuiop sunshine superman tessere1
  trustno1 welcome1 welcome123 zxcvbnm1
`.split(/\s+/).filter(Boolean));

export type PasswordLevel = "weak" | "good" | "great";

/** "weak" = refused: under 8 characters, only digits, only spaces or an obvious one. */
export function passwordLevel(password: string): PasswordLevel {
  const length = [...password].length; // like Python: one emoji is one character
  if (length < MIN_PASSWORD_LEN || length > MAX_PASSWORD_LEN || !password.trim()
    || /^\p{Nd}+$/u.test(password) || OBVIOUS.has(password.toLowerCase())) return "weak";
  return length >= GREAT_PASSWORD_LEN ? "great" : "good";
}
