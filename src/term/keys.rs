//! Keys a person presses, from either platform's input.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Char(char),
    /// Ctrl with a letter, given in lower case.
    Ctrl(char),
    Esc,
}

impl Key {
    /// The key that types `c`, or `None` for a character no key here stands for.
    pub fn from_char(c: char) -> Option<Key> {
        match c {
            '\x1b' => Some(Key::Esc),
            '\x01'..='\x1a' => Some(Key::Ctrl((b'a' + c as u8 - 1) as char)),
            c if c.is_control() => None,
            c => Some(Key::Char(c)),
        }
    }
}

/// Parses bytes read from a Unix terminal in raw mode. Escape sequences such as arrow
/// keys and Alt combinations are dropped. A lone escape byte is the Esc key.
#[cfg(any(unix, test))]
pub fn parse(bytes: &[u8], keys: &mut Vec<Key>) {
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            i += match bytes.get(i + 1) {
                None | Some(0x1b) => {
                    keys.push(Key::Esc);
                    1
                }
                Some(b'[') => {
                    let end = bytes[i + 2..]
                        .iter()
                        .position(|b| (0x40..=0x7e).contains(b));
                    end.map_or(bytes.len() - i, |e| e + 3)
                }
                Some(b'O') => 3,
                Some(_) => 2,
            };
            continue;
        }
        let len = match bytes[i] {
            0xf0.. => 4,
            0xe0.. => 3,
            0xc0.. => 2,
            _ => 1,
        };
        let end = (i + len).min(bytes.len());
        if let Some(key) = std::str::from_utf8(&bytes[i..end])
            .ok()
            .and_then(|s| s.chars().next())
            .and_then(Key::from_char)
        {
            keys.push(key);
        }
        i = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(bytes: &[u8]) -> Vec<Key> {
        let mut keys = Vec::new();
        parse(bytes, &mut keys);
        keys
    }

    #[test]
    fn plain_and_control_keys() {
        assert_eq!(keys(b"q"), [Key::Char('q')]);
        assert_eq!(keys(b"\x03"), [Key::Ctrl('c')]);
        assert_eq!(keys(b"\x1b"), [Key::Esc]);
        assert_eq!(keys("é".as_bytes()), [Key::Char('é')]);
    }

    #[test]
    fn escape_sequences_are_not_keys() {
        assert_eq!(keys(b"\x1b[A"), []);
        assert_eq!(keys(b"\x1b[1;5C"), []);
        assert_eq!(keys(b"\x1bOP"), []);
        assert_eq!(keys(b"\x1bq"), [], "Alt+q is not q");
        assert_eq!(keys(b"q\x1b[Bq"), [Key::Char('q'), Key::Char('q')]);
    }

    #[test]
    fn two_escapes_are_two_presses() {
        assert_eq!(keys(b"\x1b\x1b"), [Key::Esc, Key::Esc]);
    }
}
