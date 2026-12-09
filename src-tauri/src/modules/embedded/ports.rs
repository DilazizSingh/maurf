//! Serial ports with their USB ids, matched to boards: arduino-cli's own
//! detection for boards it knows by USB id, and a small table of the USB
//! serial chips that clones and ESP boards use.

use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardMatch {
    pub name: String,
    pub fqbn: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    pub address: String,
    /// The product name the OS reports.
    pub product: Option<String>,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    pub usb: bool,
    /// The USB serial chip (CH340, CP210x, ...) or native USB maker.
    pub chip: Option<&'static str>,
    pub boards: Vec<BoardMatch>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Link {
    pub label: &'static str,
    pub url: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Hint {
    pub text: &'static str,
    pub links: Vec<Link>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Ports {
    pub ports: Vec<Port>,
    /// Why no board may show up, while no USB port is connected.
    pub hint: Option<Hint>,
}

/// Official driver pages (wch-ic.com, silabs.com). Maurf links, never installs.
const CH340_WINDOWS: Link = Link {
    label: "CH340 driver (WCH)",
    url: "https://www.wch-ic.com/downloads/CH341SER_EXE.html",
};
const CH340_MAC: Link = Link {
    label: "CH340 driver (WCH)",
    url: "https://www.wch-ic.com/downloads/CH34XSER_MAC_ZIP.html",
};
const CP210X: Link = Link {
    label: "CP210x driver (Silicon Labs)",
    url: "https://www.silabs.com/developers/usb-to-uart-bridge-vcp-drivers",
};

pub fn chip(vid: u16, pid: u16) -> Option<&'static str> {
    Some(match (vid, pid) {
        (0x1A86, 0x55D2..=0x55D5) => "CH9102",
        (0x1A86, _) => "CH340",
        (0x10C4, _) => "CP210x",
        (0x0403, _) => "FTDI",
        (0x067B, _) => "PL2303",
        (0x2341 | 0x2A03, _) => "Arduino USB",
        (0x303A, _) => "Espressif USB",
        (0x2E8A, _) => "Raspberry Pi USB",
        (0x239A, _) => "Adafruit USB",
        (0x1B4F, _) => "SparkFun USB",
        (0x2886, _) => "Seeed USB",
        (0x16C0, _) => "Teensy USB",
        _ => return None,
    })
}

/// macOS lists each device twice (`tty.*` and `cu.*`; uploads use `cu.*`), and
/// Linux lists legacy `ttyS*` UARTs that are almost never wired.
fn keep(address: &str, usb: bool) -> bool {
    if cfg!(target_os = "macos") {
        return !address.starts_with("/dev/tty.");
    }
    if cfg!(target_os = "linux") {
        return usb || !address.starts_with("/dev/ttyS");
    }
    true
}

/// `COM3` before `COM10`.
fn natural(address: &str) -> (String, u64) {
    let head = address.trim_end_matches(|c: char| c.is_ascii_digit());
    (
        head.to_ascii_lowercase(),
        address[head.len()..].parse().unwrap_or(0),
    )
}

/// The serial ports there are now: USB first. A few milliseconds; nothing is opened.
pub fn scan() -> Vec<Port> {
    let found = serialport::available_ports().unwrap_or_default();
    let mut ports: Vec<Port> = found
        .into_iter()
        .filter_map(|p| {
            let (usb, vid, pid, product) = match p.port_type {
                serialport::SerialPortType::UsbPort(u) => {
                    (true, Some(u.vid), Some(u.pid), u.product)
                }
                _ => (false, None, None, None),
            };
            // Windows appends the port to the product name: "USB-SERIAL CH340 (COM3)".
            let product = product
                .map(|n| {
                    n.trim_end_matches(&format!(" ({})", p.port_name))
                        .trim()
                        .to_string()
                })
                .filter(|n| !n.is_empty());
            keep(&p.port_name, usb).then(|| Port {
                chip: vid.zip(pid).and_then(|(v, p)| chip(v, p)),
                address: p.port_name,
                product,
                vid,
                pid,
                usb,
                boards: Vec::new(),
            })
        })
        .collect();
    ports.sort_by(|a, b| {
        b.usb
            .cmp(&a.usb)
            .then_with(|| natural(&a.address).cmp(&natural(&b.address)))
    });
    ports.dedup_by(|a, b| a.address == b.address);
    ports
}

/// What a set of ports looks like for change detection.
pub fn key(ports: &[Port]) -> Vec<(String, Option<u16>, Option<u16>)> {
    ports
        .iter()
        .map(|p| (p.address.clone(), p.vid, p.pid))
        .collect()
}

/// `board list --format json`: the boards arduino-cli recognized, by port address.
pub fn parse_board_list(v: &Value) -> Vec<(String, Vec<BoardMatch>)> {
    let detected = v.get("detected_ports").and_then(Value::as_array);
    detected
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let address = d.pointer("/port/address")?.as_str()?.to_string();
            let boards = d
                .get("matching_boards")
                .and_then(Value::as_array)
                .into_iter()
                .flatten();
            let boards = boards
                .filter_map(|b| {
                    let name = b.get("name")?.as_str()?.to_string();
                    let fqbn = b
                        .get("fqbn")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    Some(BoardMatch { name, fqbn })
                })
                .collect();
            Some((address, boards))
        })
        .collect()
}

pub fn merge(ports: &mut [Port], matches: Vec<(String, Vec<BoardMatch>)>) {
    for (address, boards) in matches {
        if let Some(port) = ports.iter_mut().find(|p| same_port(&p.address, &address)) {
            port.boards = boards;
        }
    }
}

pub fn same_port(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// Shown while no USB serial port is connected.
pub fn hint(ports: &[Port]) -> Option<Hint> {
    if ports.iter().any(|p| p.usb) {
        return None;
    }
    Some(if cfg!(windows) {
        Hint {
            text: "No board found. Use a data USB cable (some only charge). Boards with a CH340 or CP210x USB chip need its driver on Windows.",
            links: vec![CH340_WINDOWS, CP210X],
        }
    } else if cfg!(target_os = "linux") {
        Hint {
            text: "No board found. Use a data USB cable (some only charge). If the board shows in lsusb but uploads fail, join the dialout group: sudo usermod -aG dialout $USER, then log out and back in.",
            links: Vec::new(),
        }
    } else {
        Hint {
            text: "No board found. Use a data USB cable (some only charge). Older macOS versions need a driver for CH340 and CP210x boards.",
            links: vec![CH340_MAC, CP210X],
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn port(address: &str, usb: bool) -> Port {
        Port {
            address: address.into(),
            product: None,
            vid: None,
            pid: None,
            usb,
            chip: None,
            boards: Vec::new(),
        }
    }

    #[test]
    fn knows_the_common_usb_serial_chips() {
        assert_eq!(chip(0x1A86, 0x7523), Some("CH340"));
        assert_eq!(chip(0x1A86, 0x55D4), Some("CH9102"));
        assert_eq!(chip(0x10C4, 0xEA60), Some("CP210x"));
        assert_eq!(chip(0x0403, 0x6001), Some("FTDI"));
        assert_eq!(chip(0x303A, 0x1001), Some("Espressif USB"));
        assert_eq!(chip(0x1234, 0x0001), None);
    }

    #[test]
    fn reads_arduino_cli_board_list() {
        let v = serde_json::json!({"detected_ports": [
            {"matching_boards": [{"name": "Arduino Uno", "fqbn": "arduino:avr:uno"}], "port": {"address": "COM3", "protocol": "serial"}},
            {"port": {"address": "COM1", "protocol": "serial"}},
            {"port": {}}
        ]});
        let got = parse_board_list(&v);
        assert_eq!(got.len(), 2);
        assert_eq!(
            got[0],
            (
                "COM3".to_string(),
                vec![BoardMatch {
                    name: "Arduino Uno".into(),
                    fqbn: "arduino:avr:uno".into()
                }]
            )
        );
        assert!(got[1].1.is_empty());
        assert!(parse_board_list(&serde_json::json!({})).is_empty());

        let mut ports = vec![port("COM3", true), port("COM1", false)];
        merge(&mut ports, got);
        assert_eq!(ports[0].boards[0].fqbn, "arduino:avr:uno");
    }

    #[test]
    fn hints_only_without_a_usb_port() {
        assert!(hint(&[port("COM1", false)]).is_some());
        assert!(hint(&[]).is_some());
        assert!(hint(&[port("COM5", true)]).is_none());
    }

    #[test]
    fn sorts_ports_naturally() {
        let mut names = ["COM10", "COM3", "COM1"];
        names.sort_by_key(|a| natural(a));
        assert_eq!(names, ["COM1", "COM3", "COM10"]);
    }
}
