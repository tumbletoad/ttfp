//! Keys a person presses, and turns of the mouse wheel, from either platform's input.

use std::time::{Duration, Instant};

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
    /// The mouse wheel turned away from the person, or toward them, one notch.
    WheelUp,
    WheelDown,
    /// Not a key: the terminal's reply to [`ASK_PIXELS`](super::ASK_PIXELS), the size of
    /// its window in pixels, width and height.
    WindowPixels(usize, usize),
}

/// How long an escape byte waits for the rest of its sequence before it counts as the Esc
/// key. A sequence that a terminal sends at once can still arrive over two reads.
const ESC_WAIT: Duration = Duration::from_millis(50);

/// The start of a mouse report in the oldest encoding, which three bytes follow.
const X10: &[u8] = b"\x1b[M";

/// Turns terminal input into keys. It holds back an incomplete escape sequence or
/// character until the rest arrives or `ESC_WAIT` passes, and a mouse report in the
/// oldest encoding until its rest arrives, however late.
#[derive(Default)]
pub struct Parser {
    pending: Vec<u8>,
    since: Option<Instant>,
}

impl Parser {
    /// When the held-back input expires, if any is held back.
    pub fn deadline(&self) -> Option<Instant> {
        self.since.map(|since| since + ESC_WAIT)
    }

    /// Appends the keys in `bytes`, read at `now`. Call it with no bytes when a wait ends
    /// without input, so that a lone escape byte becomes the Esc key.
    pub fn parse(&mut self, bytes: &[u8], now: Instant, keys: &mut Vec<Key>) {
        self.pending.extend_from_slice(bytes);
        let used = parse_complete(&self.pending, keys);
        self.pending.drain(..used);
        // The rest of such a report, the button and the place, may be any bytes, so it
        // must never come in as keys.
        let mouse = self.pending.starts_with(X10);
        if used > 0 || self.pending.is_empty() || mouse {
            self.since = None;
        }
        if self.pending.is_empty() || mouse {
            return;
        }
        let since = *self.since.get_or_insert(now);
        if now >= since + ESC_WAIT {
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
/// sequences other than the arrow keys and the mouse wheel, and Alt combinations, are
/// dropped.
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
        // A mouse event in the oldest encoding, ESC [ M and three bytes: the button and
        // the place, each plus 32. A terminal that cannot send the SGR encoding sends it.
        b'[' if bytes.starts_with(X10) => {
            let button = bytes.get(5).and(bytes.get(3))?.wrapping_sub(32);
            Some((6, wheel(button.into())))
        }
        // CSI, with modifiers such as ESC [ 1 ; 5 A for Ctrl+Up.
        b'[' => {
            let end = 2 + bytes[2..].iter().position(|b| (0x40..=0x7e).contains(b))?;
            let key = match (bytes[2], bytes[end]) {
                // A mouse event in the SGR encoding: ESC [ < button ; column ; row, then
                // M when a button goes down and m when it comes up. Nothing that starts
                // so is a key.
                (b'<', last) => sgr_wheel(&bytes[3..end], last),
                (_, b't') => window_pixels(&bytes[2..end]),
                (_, last) => arrow(last),
            };
            Some((end + 1, key))
        }
        // SS3, which terminals send for arrows in application cursor mode.
        b'O' => Some((3, arrow(*bytes.get(2)?))),
        _ => Some((2, None)),
    }
}

/// The turn of the wheel in an SGR mouse event `button;column;row` that ends in `last`,
/// if it is one: three numbers, and M, as the wheel comes only as a press.
fn sgr_wheel(params: &[u8], last: u8) -> Option<Key> {
    let text = std::str::from_utf8(params).ok()?;
    // `parse` takes a leading `+`, which no terminal sends.
    let digits = |field: &str| !field.is_empty() && field.bytes().all(|b| b.is_ascii_digit());
    let numbers: Vec<u32> = text
        .split(';')
        .map(|field| field.parse().ok().filter(|_| digits(field)))
        .collect::<Option<_>>()?;
    match (numbers.as_slice(), last) {
        (&[button, _, _], b'M') => wheel(button),
        _ => None,
    }
}

/// The turn of the wheel that mouse button code `button` reports, if it is one: 64 and
/// 65, plus 4, 8 and 16 for Shift, Alt and Ctrl. A drag adds 32, and the sideways wheel
/// is 66 and 67.
fn wheel(button: u32) -> Option<Key> {
    match button & !(4 | 8 | 16) {
        64 => Some(Key::WheelUp),
        65 => Some(Key::WheelDown),
        _ => None,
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

    /// The wheel comes in the SGR encoding, as one press per notch. Other mouse events,
    /// clicks, releases and drags, are not keys, and the keys around them stay keys.
    #[test]
    fn mouse_wheel_in_the_sgr_encoding() {
        assert_eq!(keys(b"\x1b[<64;10;5M"), [Key::WheelUp]);
        assert_eq!(keys(b"\x1b[<65;1;1M"), [Key::WheelDown]);
        assert_eq!(keys(b"\x1b[<68;200;60M"), [Key::WheelUp], "with Shift");
        assert_eq!(keys(b"\x1b[<81;3;3M"), [Key::WheelDown], "with Ctrl");
        assert_eq!(
            keys(b"\x1b[<64;9;9M\x1b[<64;9;9Mq\x1b[<65;9;9M"),
            [Key::WheelUp, Key::WheelUp, Key::Char('q'), Key::WheelDown]
        );
        for (bytes, what) in [
            (&b"\x1b[<0;3;3M"[..], "left press"),
            (b"\x1b[<0;3;3m", "left release"),
            (b"\x1b[<2;3;3M", "right press"),
            (b"\x1b[<32;4;3M", "drag"),
            (b"\x1b[<35;4;3M", "move"),
            (b"\x1b[<66;4;3M", "wheel left"),
            (b"\x1b[<64;4;3m", "a wheel release"),
            (b"\x1b[<;;M", "no numbers"),
            (b"\x1b[<64M", "no place"),
            (b"\x1b[<64;9M", "half a place"),
            (b"\x1b[<64;9;9;9M", "a number too many"),
            (b"\x1b[<64;9:1;9M", "not a number"),
            (b"\x1b[<+64;1;1M", "a sign"),
            (b"\x1b[<0;3;3A", "an arrow's end"),
            (b"\x1b[<64;9;9t", "a size reply's end"),
        ] {
            assert_eq!(keys(bytes), [], "{what}");
        }
    }

    /// A terminal that cannot send the SGR encoding sends the oldest one: the button and
    /// the place in three raw bytes, which are never keys, though `q` is 81 + 32.
    #[test]
    fn mouse_wheel_in_the_oldest_encoding() {
        assert_eq!(keys(b"\x1b[M`!!"), [Key::WheelUp]);
        assert_eq!(keys(b"\x1b[Ma\xff\xff"), [Key::WheelDown], "far right");
        assert_eq!(keys(b"\x1b[M qq"), [], "a click at q, q");
        assert_eq!(keys(b"\x1b[M#qrq"), [Key::Char('q')], "a release at q, r");
    }

    /// The rest of a mouse report in the oldest encoding may come long after its start,
    /// and still never comes in as keys: here a click at column 81, which encodes as `q`.
    #[test]
    fn a_late_mouse_report_never_becomes_keys() {
        let t = Instant::now();
        let late = t + 5 * ESC_WAIT;
        let mut parser = Parser::default();
        let mut keys = Vec::new();
        parser.parse(b"\x1b[M", t, &mut keys);
        assert_eq!(parser.deadline(), None, "it waits with no deadline");
        parser.parse(b"", late, &mut keys);
        parser.parse(b" q%", late, &mut keys);
        assert_eq!(keys, [], "a click");
        parser.parse(b"\x1b[M`", late, &mut keys);
        parser.parse(b"", late + 5 * ESC_WAIT, &mut keys);
        parser.parse(b"!!q", late + 5 * ESC_WAIT, &mut keys);
        assert_eq!(keys, [Key::WheelUp, Key::Char('q')]);
    }

    #[test]
    fn mouse_sequence_split_over_two_reads() {
        let t = Instant::now();
        let soon = t + ESC_WAIT / 2;
        for (first, second) in [
            (&b"\x1b[<6"[..], &b"4;10;5M"[..]),
            (b"\x1b[M", b"`!!"),
            (b"\x1b[M`!", b"!"),
        ] {
            let mut parser = Parser::default();
            let mut keys = Vec::new();
            parser.parse(first, t, &mut keys);
            assert_eq!(keys, [], "{first:?} waits for the rest");
            parser.parse(second, soon, &mut keys);
            assert_eq!(keys, [Key::WheelUp], "{first:?} then {second:?}");
        }
    }

    #[test]
    fn window_size_reply() {
        assert_eq!(
            keys(b"q[4;600;1200tq"),
            [Key::Char('q'), Key::WindowPixels(1200, 600), Key::Char('q')]
        );
        assert_eq!(keys(b"[8;30;120t"), [], "a reply in cells");
    }

    /// Alt+Shift+P sends the bytes that start a device control string. The keys after
    /// it are keys, at once.
    #[test]
    fn alt_shift_p_does_not_hold_back_the_keys_after_it() {
        let t = Instant::now();
        let mut parser = Parser::default();
        let mut keys = Vec::new();
        parser.parse(b"\x1bP", t, &mut keys);
        parser.parse(b"q\x03", t + Duration::from_millis(40), &mut keys);
        assert_eq!(keys, [Key::Char('q'), Key::Ctrl('c')]);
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
