//! New sketches and PlatformIO projects from starter templates, and examples
//! copied into a new sketch folder (the original is only ever read). Templates
//! hold no secrets: WiFi credentials go in a git-ignored `secrets.h` with
//! placeholder values.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::arduino;

const QUICK: Duration = Duration::from_secs(60);
/// Examples are a few files; anything bigger is not one.
const MAX_COPY_FILES: usize = 2000;
const MAX_COPY_BYTES: u64 = 64 << 20;
pub const TEMPLATE_PREFIX: &str = "template:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Template {
    Blink,
    Serial,
    Wifiscan,
    Webserver,
}

impl Template {
    pub const ALL: [Template; 4] = [Template::Blink, Template::Serial, Template::Wifiscan, Template::Webserver];

    pub fn id(self) -> &'static str {
        match self {
            Template::Blink => "blink",
            Template::Serial => "serial",
            Template::Wifiscan => "wifiscan",
            Template::Webserver => "webserver",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Template::Blink => "Blink",
            Template::Serial => "Serial hello world",
            Template::Wifiscan => "WiFi scan",
            Template::Webserver => "Web server",
        }
    }

    /// The sketch folder name an example copy starts from.
    fn folder(self) -> &'static str {
        match self {
            Template::Blink => "Blink",
            Template::Serial => "HelloSerial",
            Template::Wifiscan => "WiFiScan",
            Template::Webserver => "WebServer",
        }
    }

    pub fn needs_wifi(self) -> bool {
        matches!(self, Template::Wifiscan | Template::Webserver)
    }

    fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.id() == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Framework {
    Arduino,
    Espidf,
}

// ---------------------------------------------------------------- template sources

const ARDUINO_BLINK: &str = r#"// Blink: turns the board's LED on and off every second.

#ifndef LED_BUILTIN
#define LED_BUILTIN 2  // This board names no built-in LED: set the pin your LED is on.
#endif

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(1000);
  digitalWrite(LED_BUILTIN, LOW);
  delay(1000);
}
"#;

const ARDUINO_SERIAL: &str = r#"// Serial hello world: prints a greeting, then a counter every second.
// Open the Serial Monitor at 115200 baud.

unsigned long seconds = 0;

void setup() {
  Serial.begin(115200);
  delay(1000);  // gives a USB serial port time to connect
  Serial.println("Hello, world!");
}

void loop() {
  Serial.print("Running for ");
  Serial.print(++seconds);
  Serial.println(" s");
  delay(1000);
}
"#;

const ARDUINO_WIFISCAN: &str = r#"// WiFi scan: lists the networks in range every 10 seconds.
// Open the Serial Monitor at 115200 baud.

#if defined(ESP8266)
#include <ESP8266WiFi.h>
#define OPEN_NETWORK ENC_TYPE_NONE
#else
#include <WiFi.h>
#define OPEN_NETWORK WIFI_AUTH_OPEN
#endif

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(100);
  Serial.println("Ready to scan.");
}

void loop() {
  Serial.println("Scanning...");
  int found = WiFi.scanNetworks();
  if (found <= 0) {
    Serial.println("No networks found.");
  }
  for (int i = 0; i < found; i++) {
    Serial.printf("%2d  %-32s  %4d dBm  %s\n", i + 1, WiFi.SSID(i).c_str(), (int)WiFi.RSSI(i),
                  WiFi.encryptionType(i) == OPEN_NETWORK ? "open" : "secured");
  }
  WiFi.scanDelete();
  delay(10000);
}
"#;

const ARDUINO_WEBSERVER: &str = r#"// Simple web server: joins your WiFi and serves a page that switches the LED.
// Put your network name and password in secrets.h, which .gitignore keeps out of Git.
// Open the Serial Monitor at 115200 baud to see the address to open.

#include "secrets.h"

#if defined(ESP8266)
#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
ESP8266WebServer server(80);
const int LED_ON = LOW;  // the ESP8266's built-in LED lights when its pin is low
#else
#include <WiFi.h>
#include <WebServer.h>
WebServer server(80);
const int LED_ON = HIGH;
#endif

#ifndef LED_BUILTIN
#define LED_BUILTIN 2  // This board names no built-in LED: set the pin your LED is on.
#endif

bool ledOn = false;

void handleRoot() {
  String page = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width'>"
                "<title>Hello</title></head><body><h1>Hello from your board</h1><p>The LED is ";
  page += ledOn ? "on" : "off";
  page += ".</p><p><a href='/toggle'>Switch the LED</a></p></body></html>";
  server.send(200, "text/html", page);
}

void handleToggle() {
  ledOn = !ledOn;
  digitalWrite(LED_BUILTIN, ledOn ? LED_ON : !LED_ON);
  server.sendHeader("Location", "/");
  server.send(303);
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, !LED_ON);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();
  Serial.print("Open http://");
  Serial.println(WiFi.localIP());
  server.on("/", handleRoot);
  server.on("/toggle", handleToggle);
  server.begin();
}

void loop() {
  server.handleClient();
}
"#;

const IDF_BLINK: &str = r#"// Blink: turns an LED on and off every second.

#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define LED_GPIO GPIO_NUM_2  // Set the pin your LED is on.

void app_main(void)
{
    gpio_reset_pin(LED_GPIO);
    gpio_set_direction(LED_GPIO, GPIO_MODE_OUTPUT);
    int on = 0;
    while (1) {
        on = !on;
        gpio_set_level(LED_GPIO, on);
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}
"#;

const IDF_SERIAL: &str = r#"// Serial hello world: prints a greeting, then a counter every second.
// Open the Serial Monitor at 115200 baud.

#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void app_main(void)
{
    printf("Hello, world!\n");
    for (unsigned seconds = 1;; seconds++) {
        printf("Running for %u s\n", seconds);
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}
"#;

/// Shared by the two WiFi templates: NVS, the network stack and station mode.
const IDF_WIFI_INIT: &str = r#"static void wifi_init(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
}
"#;

const IDF_WIFISCAN: &str = r#"// WiFi scan: lists the networks in range every 10 seconds.
// Open the Serial Monitor at 115200 baud.

#include <stdio.h>
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#define MAX_NETWORKS 20

{WIFI_INIT}
void app_main(void)
{
    wifi_init();
    ESP_ERROR_CHECK(esp_wifi_start());
    static wifi_ap_record_t found[MAX_NETWORKS];
    while (1) {
        printf("Scanning...\n");
        ESP_ERROR_CHECK(esp_wifi_scan_start(NULL, true));
        uint16_t count = MAX_NETWORKS;
        ESP_ERROR_CHECK(esp_wifi_scan_get_ap_records(&count, found));
        if (count == 0) {
            printf("No networks found.\n");
        }
        for (int i = 0; i < count; i++) {
            printf("%2d  %-32s  %4d dBm  %s\n", i + 1, (const char *)found[i].ssid, found[i].rssi,
                   found[i].authmode == WIFI_AUTH_OPEN ? "open" : "secured");
        }
        vTaskDelay(pdMS_TO_TICKS(10000));
    }
}
"#;

const IDF_WEBSERVER: &str = r#"// Simple web server: joins your WiFi and serves a page that switches an LED.
// Put your network name and password in secrets.h, which .gitignore keeps out of Git.
// Open the Serial Monitor at 115200 baud to see the address to open.

#include <stdio.h>
#include <string.h>
#include "driver/gpio.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "nvs_flash.h"
#include "secrets.h"

#define LED_GPIO GPIO_NUM_2  // Set the pin your LED is on.
#define CONNECTED_BIT BIT0

static EventGroupHandle_t wifi_events;
static int led_on = 0;

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && (id == WIFI_EVENT_STA_START || id == WIFI_EVENT_STA_DISCONNECTED)) {
        esp_wifi_connect();
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *event = (ip_event_got_ip_t *)data;
        printf("Open http://" IPSTR "\n", IP2STR(&event->ip_info.ip));
        xEventGroupSetBits(wifi_events, CONNECTED_BIT);
    }
}

static esp_err_t root_page(httpd_req_t *req)
{
    char page[320];
    snprintf(page, sizeof page,
             "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width'>"
             "<title>Hello</title></head><body><h1>Hello from your board</h1>"
             "<p>The LED is %s.</p><p><a href='/toggle'>Switch the LED</a></p></body></html>",
             led_on ? "on" : "off");
    httpd_resp_set_type(req, "text/html");
    return httpd_resp_sendstr(req, page);
}

static esp_err_t toggle(httpd_req_t *req)
{
    led_on = !led_on;
    gpio_set_level(LED_GPIO, led_on);
    httpd_resp_set_status(req, "303 See Other");
    httpd_resp_set_hdr(req, "Location", "/");
    return httpd_resp_send(req, NULL, 0);
}

{WIFI_INIT}
void app_main(void)
{
    gpio_reset_pin(LED_GPIO);
    gpio_set_direction(LED_GPIO, GPIO_MODE_OUTPUT);
    wifi_events = xEventGroupCreate();
    wifi_init();
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi_event, NULL));
    wifi_config_t wifi = {0};
    strlcpy((char *)wifi.sta.ssid, WIFI_SSID, sizeof wifi.sta.ssid);
    strlcpy((char *)wifi.sta.password, WIFI_PASSWORD, sizeof wifi.sta.password);
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi));
    ESP_ERROR_CHECK(esp_wifi_start());
    printf("Connecting to WiFi...\n");
    xEventGroupWaitBits(wifi_events, CONNECTED_BIT, pdFALSE, pdTRUE, portMAX_DELAY);

    httpd_handle_t server = NULL;
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    ESP_ERROR_CHECK(httpd_start(&server, &config));
    httpd_uri_t root = {.uri = "/", .method = HTTP_GET, .handler = root_page};
    httpd_uri_t switch_led = {.uri = "/toggle", .method = HTTP_GET, .handler = toggle};
    httpd_register_uri_handler(server, &root);
    httpd_register_uri_handler(server, &switch_led);
}
"#;

const SECRETS: &str = r#"// Your WiFi network. .gitignore keeps this file out of Git: never commit real values.
// Replace the placeholders with your own network name and password.
#pragma once

#define WIFI_SSID "your-network-name"
#define WIFI_PASSWORD "your-network-password"
"#;

/// The template's source for a framework.
pub fn source(t: Template, framework: Framework) -> String {
    match framework {
        Framework::Arduino => match t {
            Template::Blink => ARDUINO_BLINK,
            Template::Serial => ARDUINO_SERIAL,
            Template::Wifiscan => ARDUINO_WIFISCAN,
            Template::Webserver => ARDUINO_WEBSERVER,
        }
        .to_string(),
        Framework::Espidf => match t {
            Template::Blink => IDF_BLINK.to_string(),
            Template::Serial => IDF_SERIAL.to_string(),
            Template::Wifiscan => IDF_WIFISCAN.replace("{WIFI_INIT}", IDF_WIFI_INIT),
            Template::Webserver => IDF_WEBSERVER.replace("{WIFI_INIT}", IDF_WIFI_INIT),
        },
    }
}

// ---------------------------------------------------------------- boards

/// ESP32 chips without a WiFi radio of their own.
const NO_WIFI_ESP: [&str; 2] = ["esp32h2", "esp32p4"];

/// The WiFi templates build for ESP32 and ESP8266 boards with WiFi.
pub fn fqbn_has_wifi(fqbn: &str) -> bool {
    let mut parts = fqbn.split(':');
    let (vendor, arch, board) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
    matches!((vendor, arch), ("esp32", "esp32") | ("esp8266", "esp8266")) && !NO_WIFI_ESP.contains(&board)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PioBoard {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub vendor: String,
    pub mcu: String,
    /// The frameworks Maurf has templates for, in the board's order.
    pub frameworks: Vec<String>,
    pub wifi: bool,
}

const PIO_FRAMEWORKS: [&str; 2] = ["arduino", "espidf"];

/// `pio boards --json-output`: the boards Maurf can start a project for, by vendor then name.
pub fn parse_pio_boards(v: &Value) -> Vec<PioBoard> {
    let mut boards: Vec<PioBoard> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|b| {
            let s = |k: &str| b.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
            let frameworks: Vec<String> = b
                .get("frameworks")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|f| PIO_FRAMEWORKS.contains(f))
                .map(str::to_string)
                .collect();
            let (id, platform) = (s("id"), s("platform"));
            if frameworks.is_empty() || !super::choice::valid(&id) || !super::choice::valid(&platform) {
                return None;
            }
            let esp = matches!(platform.as_str(), "espressif32" | "espressif8266");
            let radio = b.get("connectivity").and_then(Value::as_array).is_some_and(|c| c.iter().any(|x| x == "wifi"));
            Some(PioBoard { name: s("name"), vendor: s("vendor"), mcu: s("mcu"), wifi: esp && radio, id, platform, frameworks })
        })
        .collect();
    boards.sort_by_cached_key(|b| (b.vendor.to_lowercase(), b.name.to_lowercase()));
    boards
}

pub fn pio_boards(pio: &Path) -> Result<Vec<PioBoard>, String> {
    let mut cmd = std::process::Command::new(pio);
    cmd.args(["boards", "--json-output"])
        .envs(crate::modules::lsp::env::server_env_overlay())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    crate::modules::proc::hide_console(&mut cmd);
    let limits = crate::modules::proc::capture::Limits { stdout: 32 << 20, stderr: 1 << 20, stop_on_stdout_cap: false };
    let out = crate::modules::proc::capture::run(&mut cmd, QUICK, limits).map_err(|e| format!("Could not run PlatformIO: {e}"))?;
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|_| "PlatformIO did not list its boards. Check that it works in a terminal.".to_string())?;
    Ok(parse_pio_boards(&v))
}

// ---------------------------------------------------------------- creating

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewProject {
    /// "arduino" or "platformio".
    pub kind: String,
    pub name: String,
    pub parent: String,
    /// FQBN for a sketch, PlatformIO board id otherwise.
    pub board: String,
    pub framework: Option<String>,
    pub template: Template,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub root: String,
    /// The file to open first.
    pub main: String,
}

/// Arduino's sketch name rules, which also make a safe folder and CMake project name.
pub fn valid_name(name: &str) -> bool {
    const RESERVED: [&str; 22] = [
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    name.len() <= 63
        && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
        && !name.ends_with('.')
        && !RESERVED.contains(&name.split('.').next().unwrap_or_default().to_ascii_lowercase().as_str())
}

fn write(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    std::fs::write(path, text).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

/// The new project folder, which must not exist yet. A missing `parent` is created: the
/// default locations (sketchbook, PlatformIO/Projects) do not exist until first use.
fn new_folder(parent: &str, name: &str) -> Result<PathBuf, String> {
    if !valid_name(name) {
        return Err("Use up to 63 letters, numbers, dots, dashes or underscores, starting with a letter or number.".into());
    }
    let parent = Path::new(parent);
    if parent.as_os_str().is_empty() {
        return Err("Pick a location first.".into());
    }
    std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    let root = parent.join(name);
    if root.exists() {
        return Err(format!("{} already exists. Pick another name.", root.display()));
    }
    Ok(root)
}

fn check_template(t: Template, wifi: bool) -> Result<(), String> {
    if t.needs_wifi() && !wifi {
        return Err(format!("The {} template needs an ESP32 or ESP8266 board with WiFi.", t.label()));
    }
    Ok(())
}

fn finish(root: &Path, main: &Path) -> Created {
    Created { root: crate::modules::fs::to_canon(root), main: crate::modules::fs::to_canon(main) }
}

/// `<parent>/<name>/<name>.ino`, a sketch.yaml naming the board, and secrets.h for the web server.
pub fn create_sketch(parent: &str, name: &str, fqbn: &str, t: Template) -> Result<Created, String> {
    if !super::choice::valid(fqbn) || fqbn.split(':').count() < 3 {
        return Err("Pick a board.".into());
    }
    check_template(t, fqbn_has_wifi(fqbn))?;
    let root = new_folder(parent, name)?;
    let main = root.join(format!("{name}.ino"));
    write(&main, &source(t, Framework::Arduino))?;
    write(&root.join("sketch.yaml"), &format!("default_fqbn: {fqbn}\n"))?;
    if t == Template::Webserver {
        write(&root.join("secrets.h"), SECRETS)?;
        write(&root.join(".gitignore"), "secrets.h\n")?;
    }
    Ok(finish(&root, &main))
}

/// platformio.ini with one environment named after the board, plus the framework's layout.
pub fn create_pio(parent: &str, name: &str, board: &PioBoard, framework: &str, t: Template) -> Result<Created, String> {
    let fw = match framework {
        "arduino" => Framework::Arduino,
        "espidf" => Framework::Espidf,
        _ => return Err("Pick a framework.".into()),
    };
    if !board.frameworks.iter().any(|f| f == framework) {
        return Err(format!("{} does not support that framework.", board.name));
    }
    check_template(t, board.wifi)?;
    let root = new_folder(parent, name)?;
    let ini = format!("[env:{id}]\nplatform = {platform}\nboard = {id}\nframework = {framework}\nmonitor_speed = 115200\n", id = board.id, platform = board.platform);
    write(&root.join("platformio.ini"), &ini)?;
    let main = match fw {
        Framework::Arduino => {
            let main = root.join("src").join("main.cpp");
            write(&main, &format!("#include <Arduino.h>\n\n{}", source(t, fw)))?;
            main
        }
        Framework::Espidf => {
            write(&root.join("CMakeLists.txt"), &format!("cmake_minimum_required(VERSION 3.16.0)\ninclude($ENV{{IDF_PATH}}/tools/cmake/project.cmake)\nproject({name})\n"))?;
            write(&root.join("src").join("CMakeLists.txt"), "FILE(GLOB_RECURSE app_sources ${CMAKE_SOURCE_DIR}/src/*.*)\n\nidf_component_register(SRCS ${app_sources})\n")?;
            let main = root.join("src").join("main.c");
            write(&main, &source(t, fw))?;
            main
        }
    };
    for dir in ["include", "lib", "test"] {
        std::fs::create_dir_all(root.join(dir)).map_err(|e| e.to_string())?;
    }
    let mut ignore = ".pio\n".to_string();
    if t == Template::Webserver {
        // ESP-IDF compiles the src folder as its own component, so the header sits next to main.c.
        let secrets = if fw == Framework::Espidf { "src/secrets.h" } else { "include/secrets.h" };
        write(&root.join(secrets), SECRETS)?;
        ignore.push_str(secrets);
        ignore.push('\n');
    }
    write(&root.join(".gitignore"), &ignore)?;
    Ok(finish(&root, &main))
}

// ---------------------------------------------------------------- examples

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Example {
    /// Shown name: the path under the library's examples folder ("FTM/FTM_Initiator").
    pub name: String,
    /// The example folder, or `template:<id>` for a built-in one.
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExampleGroup {
    pub library: String,
    /// "builtin" (Maurf's starters), "user", or "platform" (bundled with the board's core).
    pub location: String,
    pub examples: Vec<Example>,
}

/// Maurf's starter templates that build for the board.
pub fn builtin_examples(wifi: bool) -> ExampleGroup {
    let examples = Template::ALL
        .into_iter()
        .filter(|t| wifi || !t.needs_wifi())
        .map(|t| Example { name: t.label().into(), path: format!("{TEMPLATE_PREFIX}{}", t.id()) })
        .collect();
    ExampleGroup { library: "Built-in".into(), location: "builtin".into(), examples }
}

/// `lib examples --format json`, grouped by library: user libraries, then the core's.
pub fn parse_examples(v: &Value) -> Vec<ExampleGroup> {
    let mut groups: Vec<ExampleGroup> = v
        .get("examples")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let lib = e.get("library")?;
            let library = lib.get("name")?.as_str()?.to_string();
            let base = lib.get("install_dir").and_then(Value::as_str).map(|d| Path::new(d).join("examples"));
            let location = match lib.get("location").and_then(Value::as_str) {
                Some("user") => "user",
                _ => "platform",
            };
            let mut examples: Vec<Example> = e
                .get("examples")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|p| {
                    let rel = base.as_deref().and_then(|b| Path::new(p).strip_prefix(b).ok());
                    let name = rel.map_or_else(
                        || Path::new(p).file_name().unwrap_or_default().to_string_lossy().into_owned(),
                        |r| r.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"),
                    );
                    Example { name, path: p.to_string() }
                })
                .collect();
            examples.sort_by_cached_key(|x| x.name.to_lowercase());
            (!examples.is_empty()).then_some(ExampleGroup { library, location: location.into(), examples })
        })
        .collect();
    groups.sort_by_cached_key(|g| (g.location != "user", g.library.to_lowercase()));
    groups.dedup_by(|a, b| a.library == b.library && a.location == b.location);
    groups
}

pub fn list_examples(cli: &Path, fqbn: Option<&str>) -> Result<Vec<ExampleGroup>, String> {
    let mut args = vec!["lib", "examples"];
    if let Some(fqbn) = fqbn {
        args.extend(["--fqbn", fqbn]);
    }
    arduino::run_json(&mut arduino::command(cli, &args, &[]), QUICK).map(|v| parse_examples(&v))
}

/// The sketchbook (arduino-cli's `directories.user`), or Documents/Arduino before it is installed.
pub fn sketchbook(cli: Option<&Path>) -> PathBuf {
    cli.and_then(|cli| arduino::run_json(&mut arduino::command(cli, &["config", "get", "directories.user"], &[]), QUICK).ok())
        .and_then(|v| v.as_str().filter(|s| !s.is_empty()).map(PathBuf::from))
        .or_else(|| dirs::document_dir().map(|d| d.join("Arduino")))
        .unwrap_or_else(|| PathBuf::from("Arduino"))
}

/// PlatformIO's own default project folder.
pub fn pio_projects() -> PathBuf {
    dirs::document_dir().map(|d| d.join("PlatformIO").join("Projects")).unwrap_or_else(|| PathBuf::from("PlatformIO"))
}

/// A free sketch name in `parent`: `base`, then `base_2`, `base_3`, …
fn free_name(parent: &Path, base: &str) -> Result<String, String> {
    let mut clean: String = base.chars().map(|c| if c.is_ascii_alphanumeric() || "_.-".contains(c) { c } else { '_' }).collect();
    if !clean.starts_with(|c: char| c.is_ascii_alphanumeric()) {
        clean.insert(0, 'S');
    }
    clean.truncate(56);
    let clean = clean.trim_end_matches('.').to_string();
    (1..1000)
        .map(|n| if n == 1 { clean.clone() } else { format!("{clean}_{n}") })
        .find(|n| valid_name(n) && !parent.join(n).exists())
        .ok_or_else(|| "Could not find a free sketch name.".into())
}

/// Copies files (never links) from `from` into the new folder `to`, within the size limits.
fn copy_tree(from: &Path, to: &Path, budget: &mut (usize, u64)) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target, budget)?;
        } else if kind.is_file() {
            budget.0 += 1;
            budget.1 += entry.metadata().map(|m| m.len()).unwrap_or(0);
            if budget.0 > MAX_COPY_FILES || budget.1 > MAX_COPY_BYTES {
                return Err("That example is too big to copy.".into());
            }
            std::fs::copy(entry.path(), &target).map_err(|e| format!("Could not copy {}: {e}", entry.path().display()))?;
        }
    }
    Ok(())
}

/// Copies an example sketch into a new folder in `sketchbook`, renaming its main
/// .ino to match, and records `fqbn` in its sketch.yaml. The original is only read.
pub fn copy_example(example: &Path, sketchbook: &Path, fqbn: Option<&str>) -> Result<Created, String> {
    let old = example.file_name().and_then(|n| n.to_str()).ok_or("Not an example folder.")?.to_string();
    let ino = example.join(format!("{old}.ino"));
    if !example.is_dir() || !ino.is_file() {
        return Err("That example is not a sketch folder.".into());
    }
    std::fs::create_dir_all(sketchbook).map_err(|e| format!("Could not create {}: {e}", sketchbook.display()))?;
    let name = free_name(sketchbook, &old)?;
    let root = sketchbook.join(&name);
    let mut budget = (0, 0);
    if let Err(e) = copy_tree(example, &root, &mut budget) {
        let _ = std::fs::remove_dir_all(&root);
        return Err(e);
    }
    let main = root.join(format!("{name}.ino"));
    if name != old {
        std::fs::rename(root.join(format!("{old}.ino")), &main).map_err(|e| e.to_string())?;
    }
    if let Some(fqbn) = fqbn.filter(|f| super::choice::valid(f)) {
        let yaml = root.join("sketch.yaml");
        let old_yaml = std::fs::read_to_string(&yaml).unwrap_or_default();
        write(&yaml, &super::choice::set_yaml_key(&old_yaml, "default_fqbn", Some(fqbn)))?;
    }
    Ok(finish(&root, &main))
}

/// A built-in example: the template as a new sketch in `sketchbook`.
pub fn template_example(id: &str, sketchbook: &Path, fqbn: Option<&str>) -> Result<Created, String> {
    let t = Template::from_id(id).ok_or("Unknown example.")?;
    std::fs::create_dir_all(sketchbook).map_err(|e| format!("Could not create {}: {e}", sketchbook.display()))?;
    let name = free_name(sketchbook, t.folder())?;
    match fqbn.filter(|f| super::choice::valid(f)) {
        Some(fqbn) => create_sketch(&sketchbook.to_string_lossy(), &name, fqbn, t),
        None => {
            // No board yet: the sketch opens and the board is picked in the toolbar.
            check_template(t, !t.needs_wifi())?;
            let root = new_folder(&sketchbook.to_string_lossy(), &name)?;
            let main = root.join(format!("{name}.ino"));
            write(&main, &source(t, Framework::Arduino))?;
            Ok(finish(&root, &main))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn wifi_templates_only_for_esp_boards_with_a_radio() {
        assert!(fqbn_has_wifi("esp32:esp32:esp32"));
        assert!(fqbn_has_wifi("esp32:esp32:esp32c3:CDCOnBoot=cdc"));
        assert!(fqbn_has_wifi("esp8266:esp8266:nodemcuv2"));
        assert!(!fqbn_has_wifi("esp32:esp32:esp32h2"));
        assert!(!fqbn_has_wifi("arduino:avr:uno"));
        assert_eq!(builtin_examples(false).examples.len(), 2);
        assert_eq!(builtin_examples(true).examples[3].path, "template:webserver");
    }

    #[test]
    fn names_follow_the_sketch_rules() {
        for ok in ["Blink", "my_sketch-2", "a.b", "9lives"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", "_x", "-x", "a b", "a/b", "..", "con", "CON.txt", "x.", &"a".repeat(64)] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn sketches_get_their_board_and_a_git_ignored_secrets_header() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = tmp.path().to_string_lossy().into_owned();
        let made = create_sketch(&parent, "Web", "esp32:esp32:esp32", Template::Webserver).unwrap();
        let root = tmp.path().join("Web");
        assert!(made.main.ends_with("Web.ino"));
        assert_eq!(std::fs::read_to_string(root.join("sketch.yaml")).unwrap(), "default_fqbn: esp32:esp32:esp32\n");
        assert_eq!(std::fs::read_to_string(root.join(".gitignore")).unwrap(), "secrets.h\n");
        let secrets = std::fs::read_to_string(root.join("secrets.h")).unwrap();
        assert!(secrets.contains("\"your-network-password\""));
        let code = std::fs::read_to_string(root.join("Web.ino")).unwrap();
        assert!(code.contains("#include \"secrets.h\"") && !code.contains("your-network"));
        assert!(matches!(super::super::detect::detect(&root), Some(super::super::EmbeddedProject::Arduino { sketch_yaml: true, .. })));

        assert!(create_sketch(&parent, "Web", "esp32:esp32:esp32", Template::Blink).unwrap_err().contains("already exists"));
        assert!(create_sketch(&parent, "Uno", "arduino:avr:uno", Template::Wifiscan).unwrap_err().contains("needs an ESP32"));
        assert!(create_sketch(&parent, "bad name", "arduino:avr:uno", Template::Blink).is_err());
        // A first-run default location that does not exist yet is created.
        let fresh = tmp.path().join("Documents").join("Arduino");
        create_sketch(&fresh.to_string_lossy(), "X", "arduino:avr:uno", Template::Blink).unwrap();
        assert!(fresh.join("X").join("X.ino").is_file());
        assert!(create_sketch("", "X", "arduino:avr:uno", Template::Blink).is_err());
        create_sketch(&parent, "Plain", "arduino:avr:uno", Template::Blink).unwrap();
        assert!(!tmp.path().join("Plain/.gitignore").exists());
    }

    #[test]
    fn platformio_projects_for_both_frameworks() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = tmp.path().to_string_lossy().into_owned();
        let esp = PioBoard {
            id: "esp32dev".into(),
            name: "Espressif ESP32 Dev Module".into(),
            platform: "espressif32".into(),
            vendor: "Espressif".into(),
            mcu: "ESP32".into(),
            frameworks: vec!["arduino".into(), "espidf".into()],
            wifi: true,
        };
        create_pio(&parent, "Ard", &esp, "arduino", Template::Webserver).unwrap();
        let root = tmp.path().join("Ard");
        let ini = std::fs::read_to_string(root.join("platformio.ini")).unwrap();
        assert!(ini.starts_with("[env:esp32dev]\nplatform = espressif32\nboard = esp32dev\nframework = arduino\n"));
        assert!(std::fs::read_to_string(root.join("src/main.cpp")).unwrap().starts_with("#include <Arduino.h>\n"));
        assert_eq!(std::fs::read_to_string(root.join(".gitignore")).unwrap(), ".pio\ninclude/secrets.h\n");
        assert!(root.join("include/secrets.h").is_file());
        match super::super::detect::detect(&root) {
            Some(super::super::EmbeddedProject::Platformio { environments, .. }) => assert_eq!(environments, ["esp32dev"]),
            other => panic!("{other:?}"),
        }

        let made = create_pio(&parent, "Idf", &esp, "espidf", Template::Wifiscan).unwrap();
        assert!(made.main.ends_with("src/main.c"));
        let root = tmp.path().join("Idf");
        assert!(std::fs::read_to_string(root.join("CMakeLists.txt")).unwrap().contains("project(Idf)"));
        let main = std::fs::read_to_string(root.join("src/main.c")).unwrap();
        assert!(main.contains("static void wifi_init(void)") && !main.contains("{WIFI_INIT}"));
        assert_eq!(std::fs::read_to_string(root.join(".gitignore")).unwrap(), ".pio\n");

        let uno = PioBoard { id: "uno".into(), platform: "atmelavr".into(), frameworks: vec!["arduino".into()], wifi: false, ..esp.clone() };
        assert!(create_pio(&parent, "U", &uno, "espidf", Template::Blink).is_err());
        assert!(create_pio(&parent, "U", &uno, "arduino", Template::Webserver).is_err());
        create_pio(&parent, "U", &uno, "arduino", Template::Serial).unwrap();
    }

    #[test]
    fn pio_boards_keep_supported_frameworks() {
        let v = json!([
            {"id": "uno", "name": "Arduino Uno", "platform": "atmelavr", "vendor": "Arduino", "mcu": "ATMEGA328P", "frameworks": ["arduino"]},
            {"id": "esp32dev", "name": "ESP32 Dev", "platform": "espressif32", "vendor": "Espressif", "frameworks": ["arduino", "espidf"], "connectivity": ["wifi", "bluetooth"]},
            {"id": "esp32-h2-devkitm-1", "name": "H2", "platform": "espressif32", "vendor": "Espressif", "frameworks": ["arduino", "espidf"], "connectivity": ["bluetooth"]},
            {"id": "1bitsy", "name": "1Bitsy", "platform": "ststm32", "vendor": "1BitSquared", "frameworks": ["libopencm3", "stm32cube"]}
        ]);
        let boards = parse_pio_boards(&v);
        assert_eq!(boards.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["uno", "esp32dev", "esp32-h2-devkitm-1"]);
        assert!(boards[1].wifi && !boards[2].wifi && !boards[0].wifi);
        assert_eq!(boards[1].frameworks, ["arduino", "espidf"]);
    }

    #[test]
    fn examples_group_by_library_and_copy_without_touching_the_original() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = tmp.path().join("libs/WiFi");
        let ex = lib.join("examples/FTM/FTM_Initiator");
        std::fs::create_dir_all(&ex).unwrap();
        std::fs::write(ex.join("FTM_Initiator.ino"), "void setup(){}\nvoid loop(){}\n").unwrap();
        std::fs::write(ex.join("ci.yml"), "x").unwrap();
        let v = json!({"examples": [
            {"library": {"name": "WiFi", "install_dir": lib.to_string_lossy(), "location": "platform"}, "examples": [ex.to_string_lossy()]},
            {"library": {"name": "Adafruit GFX Library", "install_dir": "C:/none", "location": "user"}, "examples": ["C:/none/examples/GFXcanvas"]},
            {"library": {"name": "Empty", "location": "user"}, "examples": []}
        ]});
        let groups = parse_examples(&v);
        assert_eq!(groups.iter().map(|g| g.library.as_str()).collect::<Vec<_>>(), ["Adafruit GFX Library", "WiFi"]);
        assert_eq!(groups[1].examples[0].name, "FTM/FTM_Initiator");
        assert_eq!(groups[0].examples[0].name, "GFXcanvas");

        let book = tmp.path().join("book");
        let first = copy_example(&ex, &book, Some("esp32:esp32:esp32")).unwrap();
        assert!(first.main.ends_with("FTM_Initiator/FTM_Initiator.ino"));
        let second = copy_example(&ex, &book, None).unwrap();
        assert!(second.main.ends_with("FTM_Initiator_2/FTM_Initiator_2.ino"));
        let root = book.join("FTM_Initiator_2");
        assert!(root.join("ci.yml").is_file() && !root.join("FTM_Initiator.ino").exists() && !root.join("sketch.yaml").exists());
        assert_eq!(std::fs::read_to_string(book.join("FTM_Initiator/sketch.yaml")).unwrap(), "default_fqbn: esp32:esp32:esp32\n");
        let mut original: Vec<_> = std::fs::read_dir(&ex).unwrap().map(|e| e.unwrap().file_name()).collect();
        original.sort();
        assert_eq!(original, ["FTM_Initiator.ino", "ci.yml"]);
        assert!(copy_example(&lib, &book, None).is_err());

        let made = template_example("blink", &book, None).unwrap();
        assert!(made.main.ends_with("Blink/Blink.ino"));
        assert!(template_example("wifiscan", &book, None).is_err());
        assert!(template_example("wifiscan", &book, Some("esp8266:esp8266:nodemcuv2")).unwrap().main.ends_with("WiFiScan/WiFiScan.ino"));
        assert!(template_example("nope", &book, None).is_err());
    }

    /// Every PlatformIO template builds:
    /// `MAURF_TEST_PIO=<pio exe> MAURF_TEST_PIO_BOARDS=uno:arduino,esp32dev:espidf cargo test pio_templates_build -- --ignored`.
    #[test]
    #[ignore]
    fn pio_templates_build() {
        let pio = PathBuf::from(std::env::var("MAURF_TEST_PIO").expect("MAURF_TEST_PIO"));
        let wanted = std::env::var("MAURF_TEST_PIO_BOARDS").unwrap_or_else(|_| "uno:arduino".into());
        let boards = pio_boards(&pio).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        for pair in wanted.split(',') {
            let (id, framework) = pair.split_once(':').unwrap();
            let board = boards.iter().find(|b| b.id == id).unwrap_or_else(|| panic!("no board {id}"));
            for t in Template::ALL.into_iter().filter(|t| !t.needs_wifi() || board.wifi) {
                let name = format!("{}_{}_{}", t.id(), id.replace('-', "_"), framework);
                let made = create_pio(&tmp.path().to_string_lossy(), &name, board, framework, t).unwrap();
                let mut cmd = std::process::Command::new(&pio);
                cmd.args(["run", "-e", id]).current_dir(&made.root).env("PLATFORMIO_DISABLE_PROGRESSBAR", "true");
                let out = cmd.output().unwrap();
                let text = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
                assert!(out.status.success(), "{} for {id} ({framework}):\n{}", t.id(), &text[text.len().saturating_sub(3000)..]);
            }
        }
    }

    /// Every template compiles for its board:
    /// `MAURF_TEST_ARDUINO_CLI=<exe> MAURF_TEST_FQBNS=arduino:avr:uno,esp32:esp32:esp32 cargo test templates_compile -- --ignored`.
    #[test]
    #[ignore]
    fn templates_compile() {
        let cli = PathBuf::from(std::env::var("MAURF_TEST_ARDUINO_CLI").expect("MAURF_TEST_ARDUINO_CLI"));
        let fqbns = std::env::var("MAURF_TEST_FQBNS").unwrap_or_else(|_| "arduino:avr:uno".into());
        let tmp = tempfile::tempdir().unwrap();
        for fqbn in fqbns.split(',') {
            for t in Template::ALL.into_iter().filter(|t| !t.needs_wifi() || fqbn_has_wifi(fqbn)) {
                let name = format!("{}_{}", t.id(), fqbn.replace(':', "_"));
                let made = create_sketch(&tmp.path().to_string_lossy(), &name, fqbn, t).unwrap();
                let build = tmp.path().join("build").join(&name);
                let mut cmd = arduino::command(&cli, &["compile", "--fqbn", fqbn, "--build-path", &build.to_string_lossy(), &made.root], &[]);
                let v = arduino::run_json(&mut cmd, Duration::from_secs(900));
                assert!(v.is_ok(), "{} for {fqbn}: {v:?}", t.id());
            }
        }
    }
}
