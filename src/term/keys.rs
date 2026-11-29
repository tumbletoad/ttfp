//! Keys a person presses, from either platform's input.

use std::time::{Duration, Instant};

use super::detect;
use crate::frame::Glyphs;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Char(char),
    /// Ctrl with a letter, given in lower case.
    Ctrl(char),
    Esc,
    Up,
    Down,
    Left,
    Right,
    /// Not a key: the terminal's reply to [`ASK_PIXELS`](super::ASK_PIXELS), the size of
    /// its window in pixels, width and height.
    WindowPixels(usize, usize),
    /// Not a key: the terminal's reply to [`ASK_VERSION`](super::ASK_VERSION), as the
    /// glyphs that terminal draws itself, or `None` for a terminal not known here.
    Version(Option<Glyphs>),
}

/// How long an escape byte waits for the rest of its sequence before it counts as the Esc
/// key. A sequence that a terminal sends at once can still arrive over two reads.
const ESC_WAIT: Duration = Duration::from_millis(50);
/// How long the start of a reply in a device control string waits for its end. Its text
/// must not turn into keys, also when it comes in slowly, such as over a network.
const REPLY_WAIT: Duration = Duration::from_secs(1);

/// Turns terminal input into keys. It holds back an incomplete escape sequence or
/// character until the rest arrives or `ESC_WAIT` passes.
#[derive(Default)]
pub struct Parser {
    pending: Vec<u8>,
    since: Option<Instant>,
}

impl Parser {
    /// When the held-back input expires, if any is held back.
    pub fn deadline(&self) -> Option<Instant> {
        let wait = match self.pending.starts_with(b"\x1bP") {
            true => REPLY_WAIT,
            false => ESC_WAIT,
        };
        self.since.map(|since| since + wait)
    }

    /// Appends the keys in `bytes`, read at `now`. Call it with no bytes when a wait ends
    /// without input, so that a lone escape byte becomes the Esc key.
    pub fn parse(&mut self, bytes: &[u8], now: Instant, keys: &mut Vec<Key>) {
        self.pending.extend_from_slice(bytes);
        let used = parse_complete(&self.pending, keys);
        self.pending.drain(..used);
        if used > 0 || self.pending.is_empty() {
            self.since = None;
        }
        if self.pending.is_empty() {
            return;
        }
        self.since.get_or_insert(now);
        if self.deadline().is_some_and(|deadline| now >= deadline) {
            if self.pending == [0x1b] {
                keys.push(Key::Esc);
            }
            self.pending.clear();
            self.since = None;
        }
    }
}

/// Appends the keys of every complete key in `bytes` and returns how many bytes they took.
/// The rest is the start of a sequence or character that is still arriving. Escape
/// sequences other than the arrow keys and the replies asked for, and Alt combinations,
/// are dropped.
fn parse_complete(bytes: &[u8], keys: &mut Vec<Key>) -> usize {
    let mut i = 0;
    while i < bytes.len() {
        let rest = &bytes[i..];
        let len = if rest[0] == 0x1b {
            match escape(rest) {
                Some((len, key)) => {
                    keys.extend(key);
                    len
                }
                None => return i,
            }
        } else {
            let len = match rest[0] {
                0xf0.. => 4,
                0xe0.. => 3,
                0xc0.. => 2,
                _ => 1,
            };
            if rest.len() < len {
                return i;
            }
            if let Some(key) = std::str::from_utf8(&rest[..len])
                .ok()
                .and_then(|s| s.chars().next())
                .and_then(from_char)
            {
                keys.push(key);
            }
            len
        };
        i += len;
    }
    i
}

/// The length and key of the escape sequence at the start of `bytes`, or `None` if it is
/// not complete yet.
fn escape(bytes: &[u8]) -> Option<(usize, Option<Key>)> {
    let arrow = |b: u8| match b {
        b'A' => Some(Key::Up),
        b'B' => Some(Key::Down),
        b'C' => Some(Key::Right),
        b'D' => Some(Key::Left),
        _ => None,
    };
    match *bytes.get(1)? {
        0x1b => Some((1, Some(Key::Esc))),
        // CSI, with modifiers such as ESC [ 1 ; 5 A for Ctrl+Up.
        b'[' => {
            let end = 2 + bytes[2..].iter().position(|b| (0x40..=0x7e).contains(b))?;
            let key = match bytes[end] {
                b't' => window_pixels(&bytes[2..end]),
                last => arrow(last),
            };
            Some((end + 1, key))
        }
        // SS3, which terminals send for arrows in application cursor mode.
        b'O' => Some((3, arrow(*bytes.get(2)?))),
        // A device control string, up to its terminator. Of these only the reply to the
        // version query means anything here.
        b'P' => {
            let end = 2 + bytes[2..].windows(2).position(|w| w == b"\x1b\\")?;
            let version = bytes[2..end].strip_prefix(b">|");
            let reply = version.map(|text| detect::from_version(&String::from_utf8_lossy(text)));
            Some((end + 2, reply.map(Key::Version)))
        }
        _ => Some((2, None)),
    }
}

/// The window size in a reply `4;height;width` to the pixel size query.
fn window_pixels(params: &[u8]) -> Option<Key> {
    let mut numbers = std::str::from_utf8(params).ok()?.split(';');
    let mut next = || numbers.next()?.parse::<usize>().ok();
    match (next()?, next()?, next()?, next()) {
        (4, height, width, None) => Some(Key::WindowPixels(width, height)),
        _ => None,
    }
}

/// The key that types `c`, or `None` for a character no key here stands for.
fn from_char(c: char) -> Option<Key> {
    match c {
        '\x01'..='\x1a' => Some(Key::Ctrl((b'a' + c as u8 - 1) as char)),
        c if c.is_control() => None,
        c => Some(Key::Char(c)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The keys in `bytes`, with no more input after them.
    fn keys(bytes: &[u8]) -> Vec<Key> {
        let mut parser = Parser::default();
        let mut keys = Vec::new();
        let now = Instant::now();
        parser.parse(bytes, now, &mut keys);
        parser.parse(b"", now + ESC_WAIT, &mut keys);
        keys
    }

    #[test]
    fn plain_and_control_keys() {
        assert_eq!(keys(b"q"), [Key::Char('q')]);
        assert_eq!(keys(b"?S"), [Key::Char('?'), Key::Char('S')]);
        assert_eq!(keys(b"\x03"), [Key::Ctrl('c')]);
        assert_eq!(keys(b"\x1b"), [Key::Esc]);
        assert_eq!(keys("é".as_bytes()), [Key::Char('é')]);
    }

    #[test]
    fn arrow_keys() {
        assert_eq!(
            keys(b"\x1b[A\x1b[B\x1b[C\x1b[D"),
            [Key::Up, Key::Down, Key::Right, Key::Left]
        );
        assert_eq!(
            keys(b"\x1bOA\x1bOB\x1bOC\x1bOD"),
            [Key::Up, Key::Down, Key::Right, Key::Left]
        );
        assert_eq!(keys(b"\x1b[1;5C"), [Key::Right], "Ctrl+Right is Right");
        assert_eq!(
            keys(b"q\x1b[Bq"),
            [Key::Char('q'), Key::Down, Key::Char('q')]
        );
    }

    #[test]
    fn other_escape_sequences_are_not_keys() {
        assert_eq!(keys(b"\x1bOP"), [], "F1");
        assert_eq!(keys(b"\x1b[3~"), [], "Delete");
        assert_eq!(keys(b"\x1bq"), [], "Alt+q is not q");
    }

    #[test]
    fn window_size_reply() {
        assert_eq!(
            keys(b"q[4;600;1200tq"),
            [Key::Char('q'), Key::WindowPixels(1200, 600), Key::Char('q')]
        );
        assert_eq!(keys(b"[8;30;120t"), [], "a reply in cells");
    }

    /// The version reply names the terminal, and its text never turns into keys, also
    /// when it arrives in pieces, or from a terminal not known here.
    #[test]
    fn version_reply() {
        assert_eq!(
            keys(b"q\x1bP>|kitty(0.40.1)\x1b\\q"),
            [
                Key::Char('q'),
                Key::Version(Some(Glyphs::Octant)),
                Key::Char('q')
            ]
        );
        assert_eq!(keys(b"\x1bP>|Contour 0.5.1\x1b\\"), [Key::Version(None)]);
        assert_eq!(
            keys(b"\x1bP1$r0m\x1b\\S"),
            [Key::Char('S')],
            "another reply"
        );

        let t = Instant::now();
        let mut parser = Parser::default();
        let mut keys = Vec::new();
        parser.parse(b"\x1bP>|WezTerm 2024", t, &mut keys);
        parser.parse(b"", t + ESC_WAIT * 4, &mut keys);
        parser.parse(b"0203-110809-5046fc22\x1b\\r", t + ESC_WAIT * 5, &mut keys);
        assert_eq!(keys, [Key::Version(Some(Glyphs::Sextant)), Key::Char('r')]);
    }

    #[test]
    fn two_escapes_are_two_presses() {
        assert_eq!(keys(b"\x1b\x1b"), [Key::Esc, Key::Esc]);
    }

    #[test]
    fn sequence_split_over_two_reads() {
        let t = Instant::now();
        let soon = t + ESC_WAIT / 2;
        for (first, second) in [
            (&b"\x1b"[..], &b"[A"[..]),
            (b"\x1b[", b"A"),
            (b"\x1bO", b"A"),
        ] {
            let mut parser = Parser::default();
            let mut keys = Vec::new();
            parser.parse(first, t, &mut keys);
            assert_eq!(keys, [], "{first:?} waits for the rest");
            assert_eq!(parser.deadline(), Some(t + ESC_WAIT));
            parser.parse(b"", soon, &mut keys);
            parser.parse(second, soon, &mut keys);
            assert_eq!(keys, [Key::Up], "{first:?} then {second:?}");
            assert_eq!(parser.deadline(), None);
        }
    }

    #[test]
    fn lone_escape_is_esc_once_the_wait_is_over() {
        let t = Instant::now();
        let mut parser = Parser::default();
        let mut keys = Vec::new();
        parser.parse(b"q\x1b", t, &mut keys);
        assert_eq!(keys, [Key::Char('q')]);
        parser.parse(b"", t + ESC_WAIT / 2, &mut keys);
        assert_eq!(keys, [Key::Char('q')]);
        parser.parse(b"", t + ESC_WAIT, &mut keys);
        assert_eq!(keys, [Key::Char('q'), Key::Esc]);
        parser.parse(b"[A", t + ESC_WAIT, &mut keys);
        assert!(!keys.contains(&Key::Up), "the late rest is not an arrow");
    }

    #[test]
    fn character_split_over_two_reads() {
        let t = Instant::now();
        let mut parser = Parser::default();
        let mut keys = Vec::new();
        let bytes = "é".as_bytes();
        parser.parse(&bytes[..1], t, &mut keys);
        parser.parse(&bytes[1..], t, &mut keys);
        assert_eq!(keys, [Key::Char('é')]);
    }
}
