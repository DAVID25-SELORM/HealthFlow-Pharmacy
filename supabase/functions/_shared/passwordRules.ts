// Password rules for the edge functions. Kept in step with src/utils/passwordRules.js (a test compares the two).
export const MIN_PASSWORD_LENGTH = 10

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd123', 'p@ssw0rd123', 'qwerty', 'qwerty123', 'qwertyuiop',
  'qwerty12345', '1234567890', '12345678910', '0123456789', '0987654321', '1111111111', '0000000000', '1234512345', 'abc1234567', 'abcd123456',
  'iloveyou123', 'welcome123', 'welcome1234', 'letmein123', 'admin12345', 'administrator', 'admin123456', 'changeme123', 'changeit123',
  'healthflow', 'healthflow1', 'healthflow123', 'healthflow2026', 'pharmacy123', 'pharmacy1234', 'ghana12345', 'ghana123456', 'monkey1234', 'football123',
])

const compact = (value: unknown) => String(value ?? '').toLowerCase().replace(/[^a-z0-9@]/g, '')

// Returns the problem in plain words, or '' when the password is acceptable.
// `email` is optional; a password built from the person's own email is refused.
export const getPasswordIssue = (password: unknown, { email = '' }: { email?: string } = {}): string => {
  const value = String(password ?? '')
  if (value.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
  if (/^(.)\1+$/.test(value)) return 'Password cannot be one character repeated.'
  if (COMMON_PASSWORDS.has(compact(value))) return 'That password is too common. Choose something harder to guess.'
  const mailbox = compact(String(email).split('@')[0])
  if (mailbox.length >= 4 && compact(value).includes(mailbox)) return 'Password cannot contain your email name.'
  return ''
}
