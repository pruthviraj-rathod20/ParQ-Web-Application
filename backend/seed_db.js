import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceRole) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env");
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseServiceRole);

async function runSeed() {
  console.log("Seeding database...");
  
  // 1. Insert Client
  const { data: clientData, error: clientErr } = await supabase
    .from('clients')
    .upsert({
      id: 'C-1001',
      name: 'Hariom ParQ Client',
      email: 'info@parq.com',
      phone: '+1234567890',
      location: 'Main Parking Structure',
      status: 'Connected'
    })
    .select();
    
  if (clientErr) {
    console.error("Error seeding client:", clientErr);
  } else {
    console.log("Client C-1001 seeded successfully:", clientData);
  }

  // 2. Insert Device
  const { data: deviceData, error: deviceErr } = await supabase
    .from('devices')
    .upsert({
      id: 'ESP32_PRO_01',
      name: 'Sensor Node 1',
      type: 'Ultrasonic Slot Sensor',
      client_id: 'C-1001',
      status: 'Active'
    })
    .select();

  if (deviceErr) {
    console.error("Error seeding device:", deviceErr);
  } else {
    console.log("Device ESP32_PRO_01 seeded successfully:", deviceData);
  }

  // 3. Insert Slot
  const { data: slotData, error: slotErr } = await supabase
    .from('slots')
    .upsert({
      client_id: 'C-1001',
      slot_number: 'slot1',
      device_id: 'ESP32_PRO_01',
      status: 0,
      distance: '450',
      label: 'Empty',
      last_seen: new Date().toISOString()
    }, { onConflict: 'client_id,slot_number' })
    .select();

  if (slotErr) {
    console.error("Error seeding slot:", slotErr);
  } else {
    console.log("Slot slot1 seeded successfully:", slotData);
  }
}

runSeed();
