//! Readings on macOS: the processor load from the Mach host's statistics. The power and
//! the graphics load need IOKit, which TTFP does not read yet.

use super::{Missing, Reading, Sample};

pub struct Source {
    host: libc::mach_port_t,
    /// The processors' ticks at the last sample: user, system, idle, nice.
    ticks: Option<[u32; 4]>,
}

impl Source {
    pub fn new() -> Source {
        #[allow(deprecated)]
        let host = unsafe { libc::mach_host_self() };
        Source { host, ticks: None }
    }

    pub fn sample(&mut self) -> Sample {
        let none = Err(Missing::NotRead);
        Sample {
            system: none,
            package: none,
            cards: none,
            cpu: self.cpu(),
            gpu: none,
            process: Err(Missing::Waiting),
        }
    }

    /// How busy the processors were since the last call.
    fn cpu(&mut self) -> Reading {
        let mut info: libc::host_cpu_load_info = unsafe { std::mem::zeroed() };
        let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;
        let status = unsafe {
            libc::host_statistics(
                self.host,
                libc::HOST_CPU_LOAD_INFO,
                (&raw mut info).cast(),
                &mut count,
            )
        };
        if status != libc::KERN_SUCCESS {
            return Err(Missing::NoCounter);
        }
        let ticks = info.cpu_ticks;
        let Some(last) = self.ticks.replace(ticks) else {
            return Err(Missing::Waiting);
        };
        // The counters wrap, so they are compared with wrapping arithmetic.
        let delta: [u32; 4] = std::array::from_fn(|i| ticks[i].wrapping_sub(last[i]));
        let idle = delta[libc::CPU_STATE_IDLE as usize];
        let busy: u32 = delta.iter().sum::<u32>() - idle;
        match busy + idle {
            0 => Err(Missing::NoCounter),
            total => Ok(busy as f32 / total as f32),
        }
    }
}
