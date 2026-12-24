//! SCS telemetry → [`westplay_shared::Telemetry`] in the bridge.
//!
//! Channel callbacks update a local snapshot; at the end of every game frame the snapshot is published to
//! the shared memory. The truck's identity comes from the "truck" configuration event and is published
//! when it changes. All SDK callbacks arrive on the game's main thread.

use std::ffi::{CStr, CString, c_char, c_void};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex};

use westplay_shared::{
    FixedStr, GAMEPLAY_EVENT_FERRY_USED, GAMEPLAY_EVENT_FINED, GAMEPLAY_EVENT_JOB_CANCELLED,
    GAMEPLAY_EVENT_JOB_DELIVERED, GAMEPLAY_EVENT_TOLLGATE_PAID, GAMEPLAY_EVENT_TRAIN_USED, GAMEPLAY_FLAG_AUTO_LOAD,
    GAMEPLAY_FLAG_AUTO_PARK, GameplayEvent, JobInfo, PlainBool, Telemetry, TruckInfo, screen_layouts, screen_supported,
};

use crate::scs::{
    ChannelCallback, ConfigurationEvent, EventCallback, GameplayEventInfo, SCS_RESULT_OK,
    SCS_TELEMETRY_EVENT_CONFIGURATION, SCS_TELEMETRY_EVENT_FRAME_END, SCS_TELEMETRY_EVENT_GAMEPLAY,
    SCS_TELEMETRY_EVENT_PAUSED, SCS_TELEMETRY_EVENT_STARTED, SCS_U32_NIL, SCS_VALUE_TYPE_BOOL,
    SCS_VALUE_TYPE_DPLACEMENT, SCS_VALUE_TYPE_FLOAT, SCS_VALUE_TYPE_FPLACEMENT, SCS_VALUE_TYPE_S32, SCS_VALUE_TYPE_U32,
    ScsValue, TelemetryInitParamsV100,
};
use crate::{bridge, log};

/// Whether the game is paused (its menu, its map: they take the mouse), as its events last said; paused until
/// it says it runs.
static PAUSED: AtomicBool = AtomicBool::new(true);

/// Whether the game is paused (any thread).
pub fn paused() -> bool {
    PAUSED.load(Ordering::Acquire)
}

/// Whether the current truck's electrics are on (lock-free mirror of `snapshot.electric_enabled`).
static ELECTRIC_ENABLED: AtomicBool = AtomicBool::new(false);

/// Whether the current truck's electrics are on (any thread, zero SeqLock read).
#[inline]
pub fn electric_enabled() -> bool {
    ELECTRIC_ENABLED.load(Ordering::Acquire)
}

/// Bitmask of screen layout indices (`0..32`) supported by the current truck (`westplay_shared::screen_supported`).
static SUPPORTED_LAYOUTS_MASK: LazyLock<AtomicU32> =
    LazyLock::new(|| AtomicU32::new(compute_supported_layouts_mask("")));

fn compute_supported_layouts_mask(truck_id: &str) -> u32 {
    let mut mask = 0u32;
    for index in 0..screen_layouts().len().min(32) {
        if screen_supported(index, truck_id) {
            mask |= 1u32 << index;
        }
    }
    mask
}

/// Whether WestPlay supports `layout` on the current truck (lock-free atomic bitmask lookup).
#[inline]
pub fn layout_supported(layout: usize) -> bool {
    if layout < 32 {
        (SUPPORTED_LAYOUTS_MASK.load(Ordering::Acquire) & (1u32 << layout)) != 0
    } else {
        let id = truck_id();
        screen_supported(layout, &id)
    }
}

/// Current truck's model id (for diagnostic logging on rare transitions; safe from any thread).
pub fn truck_id() -> String {
    TRUCK_ID.lock().unwrap_or_else(|e| e.into_inner()).as_str().to_owned()
}

/// Current truck's `(x, z)` world position (lock-free mirror for route planning).
pub fn truck_position() -> [f32; 2] {
    [f32::from_bits(TRUCK_POS_X.load(Ordering::Acquire)), f32::from_bits(TRUCK_POS_Z.load(Ordering::Acquire))]
}

static TRUCK_ID: LazyLock<Mutex<FixedStr<64>>> = LazyLock::new(|| Mutex::new(FixedStr::default()));
static TRUCK_POS_X: AtomicU32 = AtomicU32::new(0);
static TRUCK_POS_Z: AtomicU32 = AtomicU32::new(0);

/// Consolidated telemetry state written by SCS SDK callbacks strictly on the game's main thread.
struct TelemetryState {
    snapshot: Telemetry,
    head_offset: [f32; 3],
    head_default: [f32; 3],
    trailer_length: f32,
    native_camera_truck: bool,
    motor_brake_sdk: bool,
    last_published_paused: bool,
    has_published: bool,
}

impl TelemetryState {
    const fn new() -> Self {
        Self {
            snapshot: Telemetry {
                x: 0.0,
                y: 0.0,
                z: 0.0,
                heading: 0.0,
                pitch: 0.0,
                roll: 0.0,
                speed: 0.0,
                engine_rpm: 0.0,
                gear: 0,
                displayed_gear: 0,
                cruise_control_speed: 0.0,
                fuel: 0.0,
                fuel_range: 0.0,
                navigation_distance: 0.0,
                navigation_time: 0.0,
                navigation_speed_limit: 0.0,
                game_time: 0,
                local_scale: 0.0,
                dashboard_backlight: 0.0,
                electric_enabled: PlainBool::FALSE,
                engine_enabled: PlainBool::FALSE,
                parking_brake: PlainBool::FALSE,
                low_beam: PlainBool::FALSE,
                high_beam: PlainBool::FALSE,
                left_blinker: PlainBool::FALSE,
                right_blinker: PlainBool::FALSE,
                paused: PlainBool::TRUE,
                head_x: 0.0,
                head_y: 0.0,
                head_z: 0.0,
                head_heading: 0.0,
                head_pitch: 0.0,
                cabin_x: 0.0,
                cabin_y: 0.0,
                cabin_z: 0.0,
                steering: 0.0,
                camera_known: PlainBool::FALSE,
                camera_x: 0.0,
                camera_y: 0.0,
                camera_z: 0.0,
                multiplayer_time_offset: 0,
                next_rest_stop: 0,
                fuel_capacity: 0.0,
                cargo_damage: 0.0,
                wear_engine: 0.0,
                wear_transmission: 0.0,
                wear_cabin: 0.0,
                wear_chassis: 0.0,
                wear_wheels: 0.0,
                wear_trailer_chassis: 0.0,
                wear_trailer_wheels: 0.0,
                wear_trailer_body: 0.0,
                brake_air_pressure: 0.0,
                brake_air_pressure_warning: PlainBool::FALSE,
                brake_air_pressure_emergency: PlainBool::FALSE,
                brake_temperature: 0.0,
                fuel_warning: PlainBool::FALSE,
                fuel_avg_consumption: 0.0,
                adblue: 0.0,
                adblue_capacity: 0.0,
                adblue_warning: PlainBool::FALSE,
                oil_pressure: 0.0,
                oil_pressure_warning: PlainBool::FALSE,
                oil_temperature: 0.0,
                water_temperature: 0.0,
                water_temperature_warning: PlainBool::FALSE,
                battery_voltage: 0.0,
                battery_voltage_warning: PlainBool::FALSE,
                odometer: 0.0,
                rpm_limit: 0.0,
                forward_gears: 0,
                shifter_type: 0,
                retarder_level: 0,
                retarder_steps: 0,
                motor_brake: PlainBool::FALSE,
                motor_brake_level: 0,
                motor_brake_steps: 0,
                effective_throttle: 0.0,
                effective_brake: 0.0,
                hazard_warning: PlainBool::FALSE,
                light_parking: PlainBool::FALSE,
                light_beacon: PlainBool::FALSE,
                light_brake: PlainBool::FALSE,
                wipers: PlainBool::FALSE,
                differential_lock: PlainBool::FALSE,
                lift_axle_indicator: PlainBool::FALSE,
                trailer_lift_axle_indicator: PlainBool::FALSE,
                trailer_connected: PlainBool::FALSE,
                trailer_x: 0.0,
                trailer_z: 0.0,
                trailer_heading: 0.0,
                trailer_length: 0.0,
            },
            head_offset: [0.0; 3],
            head_default: [0.0; 3],
            trailer_length: 0.0,
            native_camera_truck: false,
            motor_brake_sdk: false,
            last_published_paused: false,
            has_published: false,
        }
    }

    #[inline]
    fn sync_head(&mut self) {
        self.snapshot.head_x = self.head_offset[0] + self.head_default[0];
        self.snapshot.head_y = self.head_offset[1] + self.head_default[1];
        self.snapshot.head_z = self.head_offset[2] + self.head_default[2];
    }

    #[inline]
    fn sync_trailer_length(&mut self) {
        self.snapshot.trailer_length = if self.snapshot.trailer_connected.get() { self.trailer_length } else { 0.0 };
    }

    #[inline]
    fn sync_native_camera(&self) {
        let active = self.native_camera_truck && (self.snapshot.gear < 0 || self.snapshot.displayed_gear < 0);
        bridge::set_native_camera_active(active);
    }
}

thread_local! {
    /// Main-thread-exclusive telemetry accumulator: eliminates 65 mutex lock/unlock pairs per game tick.
    static MAIN_STATE: std::cell::RefCell<TelemetryState> = const { std::cell::RefCell::new(TelemetryState::new()) };
}

#[derive(Clone, Copy)]
enum Field {
    Placement,
    Speed,
    EngineRpm,
    Gear,
    DisplayedGear,
    CruiseControl,
    Fuel,
    FuelRange,
    NavigationDistance,
    NavigationTime,
    NavigationSpeedLimit,
    GameTime,
    LocalScale,
    DashboardBacklight,
    ElectricEnabled,
    EngineEnabled,
    ParkingBrake,
    LowBeam,
    HighBeam,
    LeftBlinker,
    RightBlinker,
    HeadOffset,
    Steering,
    MultiplayerTimeOffset,
    NextRestStop,
    CargoDamage,
    WearEngine,
    WearTransmission,
    WearCabin,
    WearChassis,
    WearWheels,
    WearTrailerChassis,
    WearTrailerWheels,
    WearTrailerBody,
    BrakeAirPressure,
    BrakeAirPressureWarning,
    BrakeAirPressureEmergency,
    BrakeTemperature,
    FuelWarning,
    FuelAvgConsumption,
    Adblue,
    AdblueWarning,
    OilPressure,
    OilPressureWarning,
    OilTemperature,
    WaterTemperature,
    WaterTemperatureWarning,
    BatteryVoltage,
    BatteryVoltageWarning,
    Odometer,
    RetarderLevel,
    MotorBrake,
    EffectiveThrottle,
    EffectiveBrake,
    HazardWarning,
    LightParking,
    LightBeacon,
    LightBrake,
    Wipers,
    DifferentialLock,
    LiftAxleIndicator,
    TrailerLiftAxleIndicator,
    TrailerConnected,
    TrailerPlacement,
}

const CHANNELS: &[(&str, u32, Field)] = &[
    ("truck.world.placement", SCS_VALUE_TYPE_DPLACEMENT, Field::Placement),
    ("truck.speed", SCS_VALUE_TYPE_FLOAT, Field::Speed),
    ("truck.engine.rpm", SCS_VALUE_TYPE_FLOAT, Field::EngineRpm),
    ("truck.engine.gear", SCS_VALUE_TYPE_S32, Field::Gear),
    ("truck.displayed.gear", SCS_VALUE_TYPE_S32, Field::DisplayedGear),
    ("truck.cruise_control", SCS_VALUE_TYPE_FLOAT, Field::CruiseControl),
    ("truck.fuel.amount", SCS_VALUE_TYPE_FLOAT, Field::Fuel),
    ("truck.fuel.range", SCS_VALUE_TYPE_FLOAT, Field::FuelRange),
    ("truck.navigation.distance", SCS_VALUE_TYPE_FLOAT, Field::NavigationDistance),
    ("truck.navigation.time", SCS_VALUE_TYPE_FLOAT, Field::NavigationTime),
    ("truck.navigation.speed.limit", SCS_VALUE_TYPE_FLOAT, Field::NavigationSpeedLimit),
    ("game.time", SCS_VALUE_TYPE_U32, Field::GameTime),
    ("local.scale", SCS_VALUE_TYPE_FLOAT, Field::LocalScale),
    ("truck.dashboard.backlight", SCS_VALUE_TYPE_FLOAT, Field::DashboardBacklight),
    ("truck.electric.enabled", SCS_VALUE_TYPE_BOOL, Field::ElectricEnabled),
    ("truck.engine.enabled", SCS_VALUE_TYPE_BOOL, Field::EngineEnabled),
    ("truck.brake.parking", SCS_VALUE_TYPE_BOOL, Field::ParkingBrake),
    ("truck.light.beam.low", SCS_VALUE_TYPE_BOOL, Field::LowBeam),
    ("truck.light.beam.high", SCS_VALUE_TYPE_BOOL, Field::HighBeam),
    ("truck.light.lblinker", SCS_VALUE_TYPE_BOOL, Field::LeftBlinker),
    ("truck.light.rblinker", SCS_VALUE_TYPE_BOOL, Field::RightBlinker),
    ("truck.head.offset", SCS_VALUE_TYPE_FPLACEMENT, Field::HeadOffset),
    ("truck.effective.steering", SCS_VALUE_TYPE_FLOAT, Field::Steering),
    ("multiplayer.time.offset", SCS_VALUE_TYPE_S32, Field::MultiplayerTimeOffset),
    ("rest.stop", SCS_VALUE_TYPE_S32, Field::NextRestStop),
    ("trailer.cargo.damage", SCS_VALUE_TYPE_FLOAT, Field::CargoDamage),
    ("truck.wear.engine", SCS_VALUE_TYPE_FLOAT, Field::WearEngine),
    ("truck.wear.transmission", SCS_VALUE_TYPE_FLOAT, Field::WearTransmission),
    ("truck.wear.cabin", SCS_VALUE_TYPE_FLOAT, Field::WearCabin),
    ("truck.wear.chassis", SCS_VALUE_TYPE_FLOAT, Field::WearChassis),
    ("truck.wear.wheels", SCS_VALUE_TYPE_FLOAT, Field::WearWheels),
    ("trailer.wear.chassis", SCS_VALUE_TYPE_FLOAT, Field::WearTrailerChassis),
    ("trailer.wear.wheels", SCS_VALUE_TYPE_FLOAT, Field::WearTrailerWheels),
    ("trailer.wear.body", SCS_VALUE_TYPE_FLOAT, Field::WearTrailerBody),
    ("truck.brake.air.pressure", SCS_VALUE_TYPE_FLOAT, Field::BrakeAirPressure),
    ("truck.brake.air.pressure.warning", SCS_VALUE_TYPE_BOOL, Field::BrakeAirPressureWarning),
    ("truck.brake.air.pressure.emergency", SCS_VALUE_TYPE_BOOL, Field::BrakeAirPressureEmergency),
    ("truck.brake.temperature", SCS_VALUE_TYPE_FLOAT, Field::BrakeTemperature),
    ("truck.fuel.warning", SCS_VALUE_TYPE_BOOL, Field::FuelWarning),
    ("truck.fuel.consumption.average", SCS_VALUE_TYPE_FLOAT, Field::FuelAvgConsumption),
    ("truck.adblue", SCS_VALUE_TYPE_FLOAT, Field::Adblue),
    ("truck.adblue.warning", SCS_VALUE_TYPE_BOOL, Field::AdblueWarning),
    ("truck.oil.pressure", SCS_VALUE_TYPE_FLOAT, Field::OilPressure),
    ("truck.oil.pressure.warning", SCS_VALUE_TYPE_BOOL, Field::OilPressureWarning),
    ("truck.oil.temperature", SCS_VALUE_TYPE_FLOAT, Field::OilTemperature),
    ("truck.water.temperature", SCS_VALUE_TYPE_FLOAT, Field::WaterTemperature),
    ("truck.water.temperature.warning", SCS_VALUE_TYPE_BOOL, Field::WaterTemperatureWarning),
    ("truck.battery.voltage", SCS_VALUE_TYPE_FLOAT, Field::BatteryVoltage),
    ("truck.battery.voltage.warning", SCS_VALUE_TYPE_BOOL, Field::BatteryVoltageWarning),
    ("truck.odometer", SCS_VALUE_TYPE_FLOAT, Field::Odometer),
    ("truck.brake.retarder", SCS_VALUE_TYPE_U32, Field::RetarderLevel),
    ("truck.brake.motor", SCS_VALUE_TYPE_BOOL, Field::MotorBrake),
    ("truck.effective.throttle", SCS_VALUE_TYPE_FLOAT, Field::EffectiveThrottle),
    ("truck.effective.brake", SCS_VALUE_TYPE_FLOAT, Field::EffectiveBrake),
    ("truck.hazard.warning", SCS_VALUE_TYPE_BOOL, Field::HazardWarning),
    ("truck.light.parking", SCS_VALUE_TYPE_BOOL, Field::LightParking),
    ("truck.light.beacon", SCS_VALUE_TYPE_BOOL, Field::LightBeacon),
    ("truck.light.brake", SCS_VALUE_TYPE_BOOL, Field::LightBrake),
    ("truck.wipers", SCS_VALUE_TYPE_BOOL, Field::Wipers),
    ("truck.differential_lock", SCS_VALUE_TYPE_BOOL, Field::DifferentialLock),
    ("truck.lift_axle.indicator", SCS_VALUE_TYPE_BOOL, Field::LiftAxleIndicator),
    ("truck.trailer.lift_axle.indicator", SCS_VALUE_TYPE_BOOL, Field::TrailerLiftAxleIndicator),
    ("trailer.connected", SCS_VALUE_TYPE_BOOL, Field::TrailerConnected),
    ("trailer.world.placement", SCS_VALUE_TYPE_DPLACEMENT, Field::TrailerPlacement),
];

/// Registers the telemetry channels and events. Called from `scs_telemetry_init`.
///
/// # Safety
/// During `scs_telemetry_init`, with the parameters the game passed it.
pub unsafe fn register(params: &TelemetryInitParamsV100) {
    // SAFETY: the game's two registration functions, with the SDK's signatures (`EventRegisterFn`,
    // `ChannelRegisterFn`); the callbacks are ours, of the signatures the SDK calls, and the channel names are
    // copied by the SDK as they're registered.
    unsafe {
        let register_event: EventRegisterFn = std::mem::transmute(params.register_for_event);
        for event in [
            SCS_TELEMETRY_EVENT_FRAME_END,
            SCS_TELEMETRY_EVENT_PAUSED,
            SCS_TELEMETRY_EVENT_STARTED,
            SCS_TELEMETRY_EVENT_CONFIGURATION,
            SCS_TELEMETRY_EVENT_GAMEPLAY,
        ] {
            let result = register_event(event, on_event, std::ptr::null_mut());
            if result != SCS_RESULT_OK {
                log!("telemetry: event {event} registration failed ({result})");
            }
        }

        let register_channel: ChannelRegisterFn = std::mem::transmute(params.register_for_channel);
        let mut registered = 0;
        for (index, &(name, value_type, _)) in CHANNELS.iter().enumerate() {
            let Ok(c_name) = CString::new(name) else { continue };
            // The SDK copies the name during registration.
            let result =
                register_channel(c_name.as_ptr(), SCS_U32_NIL, value_type, 0, on_channel, index as *mut c_void);
            if result == SCS_RESULT_OK {
                registered += 1;
            } else {
                log!("telemetry: channel {name} registration failed ({result})");
            }
        }
        log!("telemetry: {registered}/{} channels registered", CHANNELS.len());
    }
}

type EventRegisterFn = unsafe extern "system" fn(u32, EventCallback, *mut c_void) -> i32;
type ChannelRegisterFn = unsafe extern "system" fn(*const c_char, u32, u32, u32, ChannelCallback, *mut c_void) -> i32;

/// # Safety
/// Called by the game, as the SDK says: on its main thread, `info` the event's (or null), alive through
/// the call.
unsafe extern "system" fn on_event(event: u32, info: *const c_void, _context: *mut c_void) {
    // SAFETY: as the SDK calls it (below), so `on_game_event` is called.
    unsafe {
        crate::hooks::contained("a telemetry event", (), || on_game_event(event, info));
    }
}

/// # Safety
/// As [`on_event`].
unsafe fn on_game_event(event: u32, info: *const c_void) {
    // SAFETY: a configuration event's `info` is the SDK's `ConfigurationEvent`, alive through the call; the
    // navigator is served on the game's main thread, where this is (`serve`'s contract).
    unsafe {
        if event == SCS_TELEMETRY_EVENT_CONFIGURATION {
            if let Some(configuration) = (info as *const ConfigurationEvent).as_ref() {
                on_configuration(configuration);
            }
            return;
        }
        if event == SCS_TELEMETRY_EVENT_GAMEPLAY {
            if let Some(gameplay) = (info as *const GameplayEventInfo).as_ref() {
                on_gameplay_event(gameplay);
            }
            return;
        }
        let (speed, paused, truck_x, truck_z) = MAIN_STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            match event {
                // Logged as they come: the screen's use and the music stop and go on with them.
                SCS_TELEMETRY_EVENT_PAUSED => {
                    if !state.snapshot.paused.get() {
                        log!("the game paused");
                    }
                    state.snapshot.paused = PlainBool::TRUE;
                    PAUSED.store(true, Ordering::Release);
                }
                SCS_TELEMETRY_EVENT_STARTED => {
                    if state.snapshot.paused.get() {
                        log!("the game runs again");
                    }
                    state.snapshot.paused = PlainBool::FALSE;
                    PAUSED.store(false, Ordering::Release);
                }
                SCS_TELEMETRY_EVENT_FRAME_END => {
                    crate::d3d::keep_present_hooked();
                    let electrics = state.snapshot.electric_enabled.get();
                    if ELECTRIC_ENABLED.load(Ordering::Relaxed) != electrics {
                        ELECTRIC_ENABLED.store(electrics, Ordering::Release);
                    }
                    state.sync_native_camera();
                    let (px, pz) = (state.snapshot.x as f32, state.snapshot.z as f32);
                    TRUCK_POS_X.store(px.to_bits(), Ordering::Release);
                    TRUCK_POS_Z.store(pz.to_bits(), Ordering::Release);
                    if let Some(bridge) = bridge::get()
                        && bridge::host_alive()
                    {
                        let paused_now = state.snapshot.paused.get();
                        let must_write = !state.has_published || !paused_now || !state.last_published_paused;
                        if must_write {
                            let camera = crate::camera::position();
                            let [camera_x, camera_y, camera_z] = camera.unwrap_or_default();
                            state.snapshot.camera_known = PlainBool::new(camera.is_some());
                            state.snapshot.camera_x = camera_x;
                            state.snapshot.camera_y = camera_y;
                            state.snapshot.camera_z = camera_z;
                            if let Some(mb) = crate::motor_brake::read() {
                                state.snapshot.motor_brake = PlainBool::new(state.motor_brake_sdk || mb.active);
                                state.snapshot.motor_brake_level = mb.level;
                                state.snapshot.motor_brake_steps = mb.steps;
                            } else {
                                state.snapshot.motor_brake = PlainBool::new(state.motor_brake_sdk);
                                state.snapshot.motor_brake_level = 0;
                                state.snapshot.motor_brake_steps = 0;
                            }
                            bridge.plugin.telemetry.write(&state.snapshot);
                            state.has_published = true;
                            state.last_published_paused = paused_now;
                        }
                    }
                    return (state.snapshot.speed, state.snapshot.paused.get(), state.snapshot.x, state.snapshot.z);
                }
                _ => {}
            }
            (0.0, true, 0.0, 0.0)
        });
        if event == SCS_TELEMETRY_EVENT_FRAME_END {
            // Whether the player's keys type into WestPlay's field: they stop the moment the truck moves.
            crate::typing::update(speed, paused);
            // The end of a frame is on the game's main thread, where its navigator may be changed.
            crate::navigation::serve();
            // Publish traffic light semaphores around the truck to the bridge.
            crate::semaphores::publish(truck_x, truck_z);
            // Publish nearby single-player AI vehicles for the digital cluster's 3D Driver Assist view.
            crate::traffic::publish(truck_x, truck_z);
        }
    }
}

/// Publishes what the game (re)configures: the truck's identity and the player's job. An empty attribute set
/// means the player has none right now.
///
/// # Safety
/// `configuration` is the game's, alive through the call (an event's `info`).
unsafe fn on_configuration(configuration: &ConfigurationEvent) {
    // SAFETY: the SDK's strings, nul-terminated and alive through the call; checked for none first.
    unsafe {
        if configuration.id.is_null() {
            return;
        }
        match CStr::from_ptr(configuration.id).to_bytes() {
            b"truck" => on_truck(configuration),
            b"controls" => on_controls(configuration),
            b"trailer" | b"trailer.0" => on_trailer(configuration),
            b"job" => on_job(configuration),
            _ => {}
        }
    }
}

/// # Safety
/// As [`on_configuration`].
unsafe fn on_truck(configuration: &ConfigurationEvent) {
    // SAFETY: the attributes' names are the SDK's strings, nul-terminated and alive through the call.
    unsafe {
        let mut truck = TruckInfo::default();
        let mut head = [0.0; 3];
        let mut cabin = [0.0; 3];
        let mut fuel_capacity = 0.0f32;
        let mut adblue_capacity = 0.0f32;
        let mut rpm_limit = 0.0f32;
        let mut forward_gears = 0u32;
        let mut retarder_steps = 0u32;
        // Each wheel's place along the vehicle (z, cm): the wheels of an axle share it (twin wheels too).
        let mut wheels_along: Vec<i32> = Vec::new();
        for attribute in configuration.attributes() {
            match CStr::from_ptr(attribute.name).to_bytes() {
                b"wheel.position" => {
                    if let Some([_, _, z]) = attribute.value.fvector() {
                        wheels_along.push((z * 100.0).round() as i32);
                    }
                    continue;
                }
                b"head.position" => {
                    head = attribute.value.fvector().unwrap_or_default();
                    continue;
                }
                b"cabin.position" => {
                    cabin = attribute.value.fvector().unwrap_or_default();
                    continue;
                }
                b"fuel.capacity" => {
                    fuel_capacity = attribute.value.float();
                    continue;
                }
                b"adblue.capacity" => {
                    adblue_capacity = attribute.value.float();
                    continue;
                }
                b"rpm.limit" => {
                    rpm_limit = attribute.value.float();
                    continue;
                }
                b"gears.forward" => {
                    forward_gears = attribute.value.u32();
                    continue;
                }
                b"retarder.steps" => {
                    retarder_steps = attribute.value.u32();
                    continue;
                }
                _ => {}
            }
            let Some(value) = attribute.value.string() else { continue };
            match CStr::from_ptr(attribute.name).to_bytes() {
                b"brand_id" => truck.brand_id = FixedStr::new(&value),
                b"brand" => truck.brand = FixedStr::new(&value),
                b"id" => truck.id = FixedStr::new(&value),
                b"name" => truck.name = FixedStr::new(&value),
                b"license.plate" => truck.plate = FixedStr::new(&value),
                b"license.plate.country.id" => truck.plate_country = FixedStr::new(&value),
                _ => {}
            }
        }
        truck.head = head;
        // An axle's wheels within 20 cm of each other along it (they share one place; an axle is a metre or more from
        // the next).
        wheels_along.sort_unstable();
        wheels_along.dedup_by(|next, first| *next - *first < 20);
        truck.axles = wheels_along.len() as u32;
        log!(
            "truck: {} {} ({}, {}), plate {:?} ({}), {} axles, head at {head:?}, cab turning at {cabin:?}",
            truck.brand.as_str(),
            truck.name.as_str(),
            truck.brand_id.as_str(),
            truck.id.as_str(),
            truck.plate.as_str(),
            truck.plate_country.as_str(),
            truck.axles
        );
        *TRUCK_ID.lock().unwrap_or_else(|e| e.into_inner()) = truck.id;
        MAIN_STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            state.head_default = head;
            state.sync_head();
            state.snapshot.cabin_x = cabin[0];
            state.snapshot.cabin_y = cabin[1];
            state.snapshot.cabin_z = cabin[2];
            state.snapshot.fuel_capacity = fuel_capacity;
            state.snapshot.adblue_capacity = adblue_capacity;
            state.snapshot.rpm_limit = rpm_limit;
            state.snapshot.forward_gears = forward_gears;
            state.snapshot.retarder_steps = retarder_steps;
            state.native_camera_truck = westplay_shared::native_camera_active(truck.id.as_str(), -1, 0);
            state.sync_native_camera();
        });
        SUPPORTED_LAYOUTS_MASK.store(compute_supported_layouts_mask(truck.id.as_str()), Ordering::Release);
        if let Some(bridge) = bridge::get() {
            bridge.plugin.truck.write(&truck);
        }
        crate::screens::truck_changed(truck.id.as_str());
    }
}

/// # Safety
/// As [`on_configuration`].
unsafe fn on_controls(configuration: &ConfigurationEvent) {
    // SAFETY: the attributes' names are the SDK's nul-terminated strings, alive through the call.
    unsafe {
        for attribute in configuration.attributes() {
            if CStr::from_ptr(attribute.name).to_bytes() == b"shifter.type"
                && let Some(kind) = attribute.value.string()
            {
                let code = match kind.as_str() {
                    "manual" => 1,
                    "hshifter" => 2,
                    _ => 0,
                };
                MAIN_STATE.with(|cell| cell.borrow_mut().snapshot.shifter_type = code);
            }
        }
    }
}

/// # Safety
/// As [`on_configuration`].
unsafe fn on_trailer(configuration: &ConfigurationEvent) {
    // SAFETY: the attributes' names are the SDK's nul-terminated strings, alive through the call.
    unsafe {
        let mut any = false;
        let mut min_z = f32::INFINITY;
        let mut max_z = f32::NEG_INFINITY;
        for attribute in configuration.attributes() {
            any = true;
            match CStr::from_ptr(attribute.name).to_bytes() {
                b"hook.position" | b"wheel.position" => {
                    if let Some([_, _, z]) = attribute.value.fvector() {
                        min_z = min_z.min(z);
                        max_z = max_z.max(z);
                    }
                }
                _ => {}
            }
        }
        let length = if !any {
            0.0
        } else if min_z.is_finite() && max_z.is_finite() && max_z > min_z {
            (max_z - min_z + 2.6).clamp(5.0, 18.0)
        } else {
            13.6
        };
        MAIN_STATE.with(|cell| {
            let mut state = cell.borrow_mut();
            state.trailer_length = length;
            state.sync_trailer_length();
        });
    }
}

/// # Safety
/// As [`on_configuration`].
unsafe fn on_job(configuration: &ConfigurationEvent) {
    // SAFETY: the attributes' names are the SDK's strings, nul-terminated and alive through the call.
    unsafe {
        let mut job = JobInfo::default();
        for attribute in configuration.attributes() {
            job.active = PlainBool::TRUE;
            let value = &attribute.value;
            let text = || FixedStr::new(&value.string().unwrap_or_default());
            match CStr::from_ptr(attribute.name).to_bytes() {
                b"cargo" => job.cargo = text(),
                b"cargo.mass" => job.cargo_mass = value.float(),
                b"cargo.loaded" => job.cargo_loaded = PlainBool::new(value.bool()),
                b"is.special.job" => job.special = PlainBool::new(value.bool()),
                b"source.city" => job.source_city = text(),
                b"source.company" => job.source_company = text(),
                b"destination.city" => job.destination_city = text(),
                b"destination.company" => job.destination_company = text(),
                b"delivery.time" => job.delivery_time = value.u32(),
                b"planned_distance.km" => job.planned_distance_km = value.u32(),
                b"income" => job.income = value.u64(),
                _ => {}
            }
        }
        log!(
            "job: {} ({} kg) from {}, {} to {}, {}",
            job.cargo.as_str(),
            job.cargo_mass,
            job.source_company.as_str(),
            job.source_city.as_str(),
            job.destination_company.as_str(),
            job.destination_city.as_str()
        );
        if let Some(bridge) = bridge::get() {
            bridge.plugin.job.write(&job);
        }
    }
}

/// Parses SCS gameplay events (`job.delivered`, `player.fined`, tolls, ferries, trains) into the bridge ring buffer.
///
/// # Safety
/// `gameplay` is the SDK's `scs_telemetry_gameplay_event_t`, alive through the call.
unsafe fn on_gameplay_event(gameplay: &GameplayEventInfo) {
    // SAFETY: the event id and attribute names are the SDK's nul-terminated strings, alive through the call.
    unsafe {
        if gameplay.id.is_null() {
            return;
        }
        let id = CStr::from_ptr(gameplay.id).to_bytes();
        let game_time = MAIN_STATE.with(|cell| cell.borrow().snapshot.game_time);
        let mut ev = GameplayEvent { game_time, ..Default::default() };
        match id {
            b"job.delivered" | b"car_job.delivered" => {
                ev.kind = GAMEPLAY_EVENT_JOB_DELIVERED;
                for attr in gameplay.attributes() {
                    if attr.name.is_null() {
                        continue;
                    }
                    let v = &attr.value;
                    match CStr::from_ptr(attr.name).to_bytes() {
                        b"revenue" => ev.amount = v.s64(),
                        b"earned.xp" => ev.earned_xp = v.s32(),
                        b"cargo.damage" => ev.cargo_damage = v.float(),
                        b"distance.km" => ev.distance_km = v.float(),
                        b"delivery.time" => ev.delivery_time = v.u32(),
                        b"auto.park.used" if v.bool() => ev.flags |= GAMEPLAY_FLAG_AUTO_PARK,
                        b"auto.load.used" if v.bool() => ev.flags |= GAMEPLAY_FLAG_AUTO_LOAD,
                        _ => {}
                    }
                }
            }
            b"job.cancelled" | b"car_job.cancelled" => {
                ev.kind = GAMEPLAY_EVENT_JOB_CANCELLED;
                for attr in gameplay.attributes() {
                    if !attr.name.is_null() && CStr::from_ptr(attr.name).to_bytes() == b"cancel.penalty" {
                        ev.amount = attr.value.s64();
                    }
                }
            }
            b"player.fined" => {
                ev.kind = GAMEPLAY_EVENT_FINED;
                for attr in gameplay.attributes() {
                    if attr.name.is_null() {
                        continue;
                    }
                    match CStr::from_ptr(attr.name).to_bytes() {
                        b"fine.offence" => ev.code = FixedStr::new(&attr.value.string().unwrap_or_default()),
                        b"fine.amount" => ev.amount = attr.value.s64(),
                        _ => {}
                    }
                }
            }
            b"player.tollgate.paid" => {
                ev.kind = GAMEPLAY_EVENT_TOLLGATE_PAID;
                for attr in gameplay.attributes() {
                    if !attr.name.is_null() && CStr::from_ptr(attr.name).to_bytes() == b"pay.amount" {
                        ev.amount = attr.value.s64();
                    }
                }
            }
            b"player.use.ferry" | b"player.use.train" => {
                ev.kind = if id == b"player.use.ferry" { GAMEPLAY_EVENT_FERRY_USED } else { GAMEPLAY_EVENT_TRAIN_USED };
                for attr in gameplay.attributes() {
                    if attr.name.is_null() {
                        continue;
                    }
                    match CStr::from_ptr(attr.name).to_bytes() {
                        b"pay.amount" => ev.amount = attr.value.s64(),
                        b"source.name" => ev.source = FixedStr::new(&attr.value.string().unwrap_or_default()),
                        b"target.name" => ev.target = FixedStr::new(&attr.value.string().unwrap_or_default()),
                        _ => {}
                    }
                }
            }
            _ => return,
        }
        log!(
            "gameplay: {} (kind={}, amount={}, code={:?})",
            String::from_utf8_lossy(id),
            ev.kind,
            ev.amount,
            ev.code.as_str()
        );
        if let Some(bridge) = bridge::get()
            && !bridge.plugin.gameplay_events.push(ev)
        {
            log!("gameplay: event queue full, dropped kind {}", ev.kind);
        }
    }
}

/// # Safety
/// Called by the game, as the SDK says: `value` the channel's (or null, no value), alive through the
/// call; `context` the index it was registered with.
unsafe extern "system" fn on_channel(_name: *const c_char, _index: u32, value: *const ScsValue, context: *mut c_void) {
    // SAFETY: SCS SDK invokes `on_channel` strictly on the game's main thread with a valid `value` matching the
    // registered type (or null). Skipping `catch_unwind` and global `Mutex` here eliminates 65 lock/unwind pairs/tick.
    unsafe {
        on_channel_value(value, context);
    }
}

/// # Safety
/// As [`on_channel`].
unsafe fn on_channel_value(value: *const ScsValue, context: *mut c_void) {
    // SAFETY: `value` is the SDK's, of the type the channel was registered with (each `Field` reads its own),
    // or null.
    unsafe {
        let Some(&(_, _, field)) = CHANNELS.get(context as usize) else { return };
        MAIN_STATE.with(|cell| {
            let Ok(mut state) = cell.try_borrow_mut() else { return };
            // A null value means the channel currently has no value (e.g. no truck); reset to the default.
            let Some(value) = value.as_ref() else {
                reset(&mut state, field);
                return;
            };
            let s = &mut state.snapshot;
            match field {
                Field::Placement => {
                    let p = value.dplacement();
                    (s.x, s.y, s.z) = (p.x, p.y, p.z);
                    (s.heading, s.pitch, s.roll) = (p.heading, p.pitch, p.roll);
                }
                Field::Speed => s.speed = value.float(),
                Field::EngineRpm => s.engine_rpm = value.float(),
                Field::Gear => s.gear = value.s32(),
                Field::DisplayedGear => s.displayed_gear = value.s32(),
                Field::CruiseControl => s.cruise_control_speed = value.float(),
                Field::Fuel => s.fuel = value.float(),
                Field::FuelRange => s.fuel_range = value.float(),
                Field::NavigationDistance => s.navigation_distance = value.float(),
                Field::NavigationTime => s.navigation_time = value.float(),
                Field::NavigationSpeedLimit => s.navigation_speed_limit = value.float(),
                Field::GameTime => s.game_time = value.u32(),
                Field::LocalScale => s.local_scale = value.float(),
                Field::DashboardBacklight => s.dashboard_backlight = value.float(),
                Field::ElectricEnabled => {
                    let on = value.bool();
                    s.electric_enabled = PlainBool::new(on);
                    if ELECTRIC_ENABLED.load(Ordering::Relaxed) != on {
                        ELECTRIC_ENABLED.store(on, Ordering::Release);
                    }
                }
                Field::EngineEnabled => s.engine_enabled = PlainBool::new(value.bool()),
                Field::ParkingBrake => s.parking_brake = PlainBool::new(value.bool()),
                Field::LowBeam => s.low_beam = PlainBool::new(value.bool()),
                Field::HighBeam => s.high_beam = PlainBool::new(value.bool()),
                Field::LeftBlinker => s.left_blinker = PlainBool::new(value.bool()),
                Field::RightBlinker => s.right_blinker = PlainBool::new(value.bool()),
                Field::HeadOffset => {
                    let p = value.fplacement();
                    state.head_offset = [p.x, p.y, p.z];
                    state.snapshot.head_heading = p.heading;
                    state.snapshot.head_pitch = p.pitch;
                    state.sync_head();
                }
                Field::Steering => s.steering = value.float(),
                Field::MultiplayerTimeOffset => s.multiplayer_time_offset = value.s32(),
                Field::NextRestStop => s.next_rest_stop = value.s32(),
                Field::CargoDamage => s.cargo_damage = value.float(),
                Field::WearEngine => s.wear_engine = value.float(),
                Field::WearTransmission => s.wear_transmission = value.float(),
                Field::WearCabin => s.wear_cabin = value.float(),
                Field::WearChassis => s.wear_chassis = value.float(),
                Field::WearWheels => s.wear_wheels = value.float(),
                Field::WearTrailerChassis => s.wear_trailer_chassis = value.float(),
                Field::WearTrailerWheels => s.wear_trailer_wheels = value.float(),
                Field::WearTrailerBody => s.wear_trailer_body = value.float(),
                Field::BrakeAirPressure => s.brake_air_pressure = value.float(),
                Field::BrakeAirPressureWarning => s.brake_air_pressure_warning = PlainBool::new(value.bool()),
                Field::BrakeAirPressureEmergency => s.brake_air_pressure_emergency = PlainBool::new(value.bool()),
                Field::BrakeTemperature => s.brake_temperature = value.float(),
                Field::FuelWarning => s.fuel_warning = PlainBool::new(value.bool()),
                Field::FuelAvgConsumption => s.fuel_avg_consumption = value.float(),
                Field::Adblue => s.adblue = value.float(),
                Field::AdblueWarning => s.adblue_warning = PlainBool::new(value.bool()),
                Field::OilPressure => s.oil_pressure = value.float(),
                Field::OilPressureWarning => s.oil_pressure_warning = PlainBool::new(value.bool()),
                Field::OilTemperature => s.oil_temperature = value.float(),
                Field::WaterTemperature => s.water_temperature = value.float(),
                Field::WaterTemperatureWarning => s.water_temperature_warning = PlainBool::new(value.bool()),
                Field::BatteryVoltage => s.battery_voltage = value.float(),
                Field::BatteryVoltageWarning => s.battery_voltage_warning = PlainBool::new(value.bool()),
                Field::Odometer => s.odometer = value.float(),
                Field::RetarderLevel => s.retarder_level = value.u32(),
                Field::MotorBrake => {
                    state.motor_brake_sdk = value.bool();
                    state.snapshot.motor_brake = PlainBool::new(state.motor_brake_sdk);
                }
                Field::EffectiveThrottle => s.effective_throttle = value.float(),
                Field::EffectiveBrake => s.effective_brake = value.float(),
                Field::HazardWarning => s.hazard_warning = PlainBool::new(value.bool()),
                Field::LightParking => s.light_parking = PlainBool::new(value.bool()),
                Field::LightBeacon => s.light_beacon = PlainBool::new(value.bool()),
                Field::LightBrake => s.light_brake = PlainBool::new(value.bool()),
                Field::Wipers => s.wipers = PlainBool::new(value.bool()),
                Field::DifferentialLock => s.differential_lock = PlainBool::new(value.bool()),
                Field::LiftAxleIndicator => s.lift_axle_indicator = PlainBool::new(value.bool()),
                Field::TrailerLiftAxleIndicator => s.trailer_lift_axle_indicator = PlainBool::new(value.bool()),
                Field::TrailerConnected => {
                    s.trailer_connected = PlainBool::new(value.bool());
                    state.sync_trailer_length();
                }
                Field::TrailerPlacement => {
                    let p = value.dplacement();
                    (s.trailer_x, s.trailer_z, s.trailer_heading) = (p.x, p.z, p.heading);
                }
            }
        });
    }
}

fn reset(state: &mut TelemetryState, field: Field) {
    let d = Telemetry::default();
    let s = &mut state.snapshot;
    match field {
        Field::Placement => {
            (s.x, s.y, s.z) = (d.x, d.y, d.z);
            (s.heading, s.pitch, s.roll) = (d.heading, d.pitch, d.roll);
        }
        Field::Speed => s.speed = d.speed,
        Field::EngineRpm => s.engine_rpm = d.engine_rpm,
        Field::Gear => {
            s.gear = d.gear;
            state.sync_native_camera();
        }
        Field::DisplayedGear => {
            s.displayed_gear = d.displayed_gear;
            state.sync_native_camera();
        }
        Field::CruiseControl => s.cruise_control_speed = d.cruise_control_speed,
        Field::Fuel => s.fuel = d.fuel,
        Field::FuelRange => s.fuel_range = d.fuel_range,
        Field::NavigationDistance => s.navigation_distance = d.navigation_distance,
        Field::NavigationTime => s.navigation_time = d.navigation_time,
        Field::NavigationSpeedLimit => s.navigation_speed_limit = d.navigation_speed_limit,
        Field::GameTime => s.game_time = d.game_time,
        Field::LocalScale => s.local_scale = d.local_scale,
        Field::DashboardBacklight => s.dashboard_backlight = d.dashboard_backlight,
        Field::ElectricEnabled => {
            s.electric_enabled = d.electric_enabled;
            if ELECTRIC_ENABLED.load(Ordering::Relaxed) {
                ELECTRIC_ENABLED.store(false, Ordering::Release);
            }
        }
        Field::EngineEnabled => s.engine_enabled = d.engine_enabled,
        Field::ParkingBrake => s.parking_brake = d.parking_brake,
        Field::LowBeam => s.low_beam = d.low_beam,
        Field::HighBeam => s.high_beam = d.high_beam,
        Field::LeftBlinker => s.left_blinker = d.left_blinker,
        Field::RightBlinker => s.right_blinker = d.right_blinker,
        Field::HeadOffset => {
            state.head_offset = [0.0; 3];
            state.snapshot.head_heading = d.head_heading;
            state.snapshot.head_pitch = d.head_pitch;
            state.sync_head();
        }
        Field::Steering => s.steering = d.steering,
        Field::MultiplayerTimeOffset => s.multiplayer_time_offset = d.multiplayer_time_offset,
        Field::NextRestStop => s.next_rest_stop = d.next_rest_stop,
        Field::CargoDamage => s.cargo_damage = d.cargo_damage,
        Field::WearEngine => s.wear_engine = d.wear_engine,
        Field::WearTransmission => s.wear_transmission = d.wear_transmission,
        Field::WearCabin => s.wear_cabin = d.wear_cabin,
        Field::WearChassis => s.wear_chassis = d.wear_chassis,
        Field::WearWheels => s.wear_wheels = d.wear_wheels,
        Field::WearTrailerChassis => s.wear_trailer_chassis = d.wear_trailer_chassis,
        Field::WearTrailerWheels => s.wear_trailer_wheels = d.wear_trailer_wheels,
        Field::WearTrailerBody => s.wear_trailer_body = d.wear_trailer_body,
        Field::BrakeAirPressure => s.brake_air_pressure = d.brake_air_pressure,
        Field::BrakeAirPressureWarning => s.brake_air_pressure_warning = d.brake_air_pressure_warning,
        Field::BrakeAirPressureEmergency => s.brake_air_pressure_emergency = d.brake_air_pressure_emergency,
        Field::BrakeTemperature => s.brake_temperature = d.brake_temperature,
        Field::FuelWarning => s.fuel_warning = d.fuel_warning,
        Field::FuelAvgConsumption => s.fuel_avg_consumption = d.fuel_avg_consumption,
        Field::Adblue => s.adblue = d.adblue,
        Field::AdblueWarning => s.adblue_warning = d.adblue_warning,
        Field::OilPressure => s.oil_pressure = d.oil_pressure,
        Field::OilPressureWarning => s.oil_pressure_warning = d.oil_pressure_warning,
        Field::OilTemperature => s.oil_temperature = d.oil_temperature,
        Field::WaterTemperature => s.water_temperature = d.water_temperature,
        Field::WaterTemperatureWarning => s.water_temperature_warning = d.water_temperature_warning,
        Field::BatteryVoltage => s.battery_voltage = d.battery_voltage,
        Field::BatteryVoltageWarning => s.battery_voltage_warning = d.battery_voltage_warning,
        Field::Odometer => s.odometer = d.odometer,
        Field::RetarderLevel => s.retarder_level = d.retarder_level,
        Field::MotorBrake => {
            state.motor_brake_sdk = d.motor_brake.get();
            state.snapshot.motor_brake = d.motor_brake;
            state.snapshot.motor_brake_level = d.motor_brake_level;
            state.snapshot.motor_brake_steps = d.motor_brake_steps;
        }
        Field::EffectiveThrottle => s.effective_throttle = d.effective_throttle,
        Field::EffectiveBrake => s.effective_brake = d.effective_brake,
        Field::HazardWarning => s.hazard_warning = d.hazard_warning,
        Field::LightParking => s.light_parking = d.light_parking,
        Field::LightBeacon => s.light_beacon = d.light_beacon,
        Field::LightBrake => s.light_brake = d.light_brake,
        Field::Wipers => s.wipers = d.wipers,
        Field::DifferentialLock => s.differential_lock = d.differential_lock,
        Field::LiftAxleIndicator => s.lift_axle_indicator = d.lift_axle_indicator,
        Field::TrailerLiftAxleIndicator => s.trailer_lift_axle_indicator = d.trailer_lift_axle_indicator,
        Field::TrailerConnected => {
            s.trailer_connected = d.trailer_connected;
            state.sync_trailer_length();
        }
        Field::TrailerPlacement => {
            (s.trailer_x, s.trailer_z, s.trailer_heading) = (d.trailer_x, d.trailer_z, d.trailer_heading);
        }
    }
}
