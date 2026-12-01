//! Error type shared by all modules.
#![forbid(unsafe_code)]

use std::fmt;

/// Errors returned by the safe Rust API. The C ABI maps them to `HxrStatus` codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// An argument is out of range or inconsistent (message names the argument).
    BadArg(&'static str),
    /// The input ended before a mandatory structure was complete.
    Truncated,
    /// The input is a format this crate does not handle.
    Unsupported,
    /// The input is structurally invalid.
    Invalid(&'static str),
    /// A caller-provided output buffer is too small.
    BufferTooSmall,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::BadArg(m) => write!(f, "bad argument: {m}"),
            Error::Truncated => write!(f, "input truncated"),
            Error::Unsupported => write!(f, "unsupported format"),
            Error::Invalid(m) => write!(f, "invalid data: {m}"),
            Error::BufferTooSmall => write!(f, "output buffer too small"),
        }
    }
}

impl std::error::Error for Error {}

/// Crate-wide result alias.
pub type Result<T> = std::result::Result<T, Error>;
