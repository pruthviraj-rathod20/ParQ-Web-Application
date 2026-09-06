// ─────────────────────────────────────────────────────────
//  ParQ - HC-SR04 Parking Sensor
//  Converted from Blynk → MQTT (PubSubClient)
//  All original logic preserved (deep sleep, thresholds,
//  smart distance, only-send-on-change)
// ─────────────────────────────────────────────────────────

#include <WiFi.h>
#include <PubSubClient.h>
#include <Preferences.h>

// ── WiFi ──────────────────────────────────────────────────
char ssid[] = "mayur_5";
char pass[] = "mayur@1234";

// ── MQTT Broker ───────────────────────────────────────────
// Free public broker — no account needed
const char* MQTT_BROKER = "broker.emqx.io";
const int   MQTT_PORT   = 1883;

// The topic is now dynamically generated using the DEVICE_ID
// e.g. "parq/ESP32_PRO_01/status"
String MQTT_TOPIC;

// Unique hardware ID for THIS specific sensor board
// Register this exact ID in the Global Inventory on your dashboard!
const char* DEVICE_ID   = "ESP32_PRO_01";

// ── Pins (unchanged from your original) ───────────────────
#define TRIG_PIN 2
#define ECHO_PIN 4

// ── Thresholds (unchanged from your original) ─────────────
#define ENTER_THRESHOLD 350
#define EXIT_THRESHOLD  420

// ── Deep sleep duration (unchanged) ───────────────────────
#define SLEEP_TIME 30   // seconds

// ── Globals ───────────────────────────────────────────────
Preferences prefs;
long        duration;
int         distance;
int         previousStatus;
int         currentStatus;
int         emptyCounter;
int         occupiedCounter;

WiFiClient   espClient;
PubSubClient mqttClient(espClient);

// ── Distance reading (unchanged from your original) ───────
int readDistance()
{
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(5);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  duration = pulseIn(ECHO_PIN, HIGH, 25000);
  distance = duration * 0.1715;

  if (distance == 0 || distance > 2000)
    distance = 2000;

  return distance;
}

// ── Averaged reading (unchanged from your original) ───────
int smartDistance()
{
  int r[3];
  for (int i = 0; i < 3; i++) {
    r[i] = readDistance();
    delay(50);
  }
  return (r[0] + r[1] + r[2]) / 3;
}

// ── Send via MQTT (replaces your sendToBlynk) ─────────────
void sendToMQTT()
{
  Serial.println("Connecting WiFi...");
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(100);
  WiFi.begin(ssid, pass);

  int t = 0;
  // Increased timeout: 40 loops * 500ms = 20 seconds
  while (WiFi.status() != WL_CONNECTED && t < 40) {
    delay(500);
    Serial.print(".");
    t++;
  }

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("\nWiFi failed — skipping send");
    return;
  }

  Serial.println("\nWiFi Connected");

  // Configure MQTT Broker
  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);

  // Dynamically create topic based on Device ID
  MQTT_TOPIC = String("parq/") + DEVICE_ID + "/status";

  Serial.print("Connecting MQTT...");
  if (mqttClient.connect(DEVICE_ID)) {
    Serial.println(" Connected!");

    // Build JSON payload with self-describing device_id
    // e.g. {"device_id":"ESP32_PRO_01","status":1,"distance":245,"label":"Occupied"}
    char payload[128];
    const char* label = (currentStatus == 1) ? "Occupied" : "Empty";
    snprintf(payload, sizeof(payload),
             "{\"device_id\":\"%s\",\"status\":%d,\"distance\":%d,\"label\":\"%s\"}",
             DEVICE_ID, currentStatus, distance, label);

    mqttClient.publish(MQTT_TOPIC.c_str(), payload, true); // retained=true
    Serial.print("Published to ");
    Serial.print(MQTT_TOPIC);
    Serial.print(" → ");
    Serial.println(payload);

    delay(1500); // give broker time to receive
  } else {
    Serial.print("MQTT failed, rc=");
    Serial.println(mqttClient.state());
  }

  // Disconnect cleanly before deep sleep
  mqttClient.disconnect();
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
}

// ── Setup (runs every wake from deep sleep) ───────────────
void setup()
{
  Serial.begin(115200);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);

  prefs.begin("parking", false);
  // Default to -1 so first boot always transmits initial status to Supabase
  previousStatus  = prefs.getInt("status", -1);
  emptyCounter    = prefs.getInt("empty",  0);
  occupiedCounter = prefs.getInt("occ",    0);
  int wakeCount   = prefs.getInt("wake",   0);

  int dist = smartDistance();
  distance = dist; // keep global updated for payload

  Serial.print("Distance: ");
  Serial.println(dist);

  // ── Parking threshold logic ─────────────────
  if (dist < ENTER_THRESHOLD)
  {
    occupiedCounter++;
    emptyCounter = 0;

    if (occupiedCounter >= 2) {
      currentStatus   = 1;
      occupiedCounter = 0;
    } else {
      currentStatus = (previousStatus == -1) ? 1 : previousStatus;
    }
  }
  else if (dist > EXIT_THRESHOLD)
  {
    emptyCounter++;
    occupiedCounter = 0;

    if (emptyCounter >= 2) {
      currentStatus = 0;
      emptyCounter  = 0;
    } else {
      currentStatus = (previousStatus == -1) ? 0 : previousStatus;
    }
  }
  else
  {
    currentStatus = (previousStatus == -1) ? 0 : previousStatus;
  }

  wakeCount++;
  bool forceHeartbeat = (wakeCount >= 10); // Send heartbeat every ~5 minutes
  if (forceHeartbeat) {
    wakeCount = 0;
  }

  Serial.print("Previous: "); Serial.println(previousStatus);
  Serial.print("Current:  "); Serial.println(currentStatus);

  // Send when status changes, on initial boot, or on periodic heartbeat
  if (currentStatus != previousStatus || forceHeartbeat)
  {
    Serial.println(forceHeartbeat ? "Heartbeat interval → Sending via MQTT" : "Status changed → Sending via MQTT");
    sendToMQTT();
    prefs.putInt("status", currentStatus);
  }

  prefs.putInt("empty", emptyCounter);
  prefs.putInt("occ",   occupiedCounter);
  prefs.putInt("wake",  wakeCount);
  prefs.end();

  Serial.println("Going to sleep...");
  esp_sleep_enable_timer_wakeup(SLEEP_TIME * 1000000ULL);
  esp_deep_sleep_start();
}

void loop() {}
