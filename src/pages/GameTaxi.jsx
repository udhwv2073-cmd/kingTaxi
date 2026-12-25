// src/pages/GameTaxi.jsx — King Taxi page: Three.js showroom/shift, Web Audio, HUD, touch pad and screens.
// Simulation rules live in taxiLogic.js / taxiCity.js / taxiSession.js; this component only wires UI, input and audio.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buyPaint, buyUpgrade, nitroCapacity, refillNitro, NITRO_SECONDS,
} from '../game/taxiLogic.js';
import { loadCity } from '../game/cityCatalog.js';
import { nextCamera } from '../game/taxiControls.js';
import {
  isCoarsePointer, isPortraitViewport, isTouchDevice, mapSize as mapSizeFor, screenQuality, trafficCount,
} from '../game/taxiUi.js';
import { loadTaxiModels, MODEL_NAMES } from '../game/taxiModels.js';
import { createTaxiScene } from '../game/taxi3d.js';
import { createTaxiAudio } from '../game/taxiAudio.js';
import {
  createGame, startDay, endDay, requestTow, setCity, stepPlaying, makeHud, makeMapState, resetInput, arriveCity,
  roadParams,
} from '../game/taxiSession.js';
import { isRtl, makeT } from '../i18n/dict.js';
import { loadSave, persistSave } from '../lib/save.js';
import TaxiHud from '../components/TaxiHud.jsx';
import GameTouchPad, { createPad, resetPad } from '../components/GameTouchPad.jsx';
import {
  CityScreen, DaySummaryScreen, GarageScreen, LoadingScreen, MenuScreen, PauseScreen, SettingsScreen,
} from '../components/TaxiScreens.jsx';
import { IconRotate } from '../components/TaxiIcons.jsx';

const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight',
]);
const PREVENT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
const MUSIC_SCREENS = new Set(['menu', 'cities', 'garage', 'settings', 'results']);

function isTypingTarget(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

function isInteractive(el) {
  if (!el || typeof el !== 'object' || typeof el.closest !== 'function') return false;
  return !!el.closest('button, a, input, select, textarea, [role="button"], [role="switch"], [role="tab"], [contenteditable="true"]');
}

function pollGamepad() {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
    const pads = navigator.getGamepads();
    if (!pads) return null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) return p;
    }
  } catch { /* gamepad API blocked */ }
  return null;
}

function applySavedToGame(g, saved) {
  const s = (saved && saved.settings) || {};
  const up = (saved && saved.upgrades) || {};
  g.touchControl = ['buttons', 'joystick', 'tilt'].includes(s.control) ? s.control : 'buttons';
  g.autoGas = !!s.autoGas;
  g.tiltSens = Number.isFinite(+s.tiltSens) ? Math.max(0.5, Math.min(2, +s.tiltSens)) : 1;
  g.vibrateOn = s.vibrate !== false;
  g.params = roadParams(g); // keeps the motorway top speed when a setting changes on the Autobahn
  g.nitroCap = nitroCapacity(up) * NITRO_SECONDS;
  return g;
}

export default function GameTaxi({ lang = 'ar', onLang }) {
  const [forceTouch] = useState(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('touch');
      return q === '1' || q === 'true';
    } catch { return false; }
  });
  const [touch] = useState(() => isTouchDevice(forceTouch));
  const [coarse] = useState(() => forceTouch || isCoarsePointer());
  const t = useMemo(() => makeT(lang), [lang]);
  const rtl = isRtl(lang);
  const [cityLoading, setCityLoading] = useState(null);
  const [cityError, setCityError] = useState(null);

  const [screen, setScreen] = useState('loading');
  const [progress, setProgress] = useState({ done: 0, total: MODEL_NAMES.length });
  const [loadError, setLoadError] = useState(null);
  const [save, setSave] = useState(() => loadSave());
  const [hud, setHud] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [tiltStatus, setTiltStatus] = useState('idle');
  const [portrait, setPortrait] = useState(() => isPortraitViewport());
  const [mapVisible, setMapVisible] = useState(true);
  const [pad] = useState(createPad);

  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const mapRef = useRef(null);
  const gameRef = useRef(null);
  const screenRef = useRef('loading');
  const originRef = useRef('menu');
  const saveRef = useRef(save);
  const audioRef = useRef(null);
  const sceneRef = useRef(null);
  const langRef = useRef(lang);
  const tRef = useRef(t);
  const musicOnRef = useRef(false);
  const actionsRef = useRef({});

  useEffect(() => { langRef.current = lang; tRef.current = t; }, [lang, t]);
  useEffect(() => { saveRef.current = save; }, [save]);

  const goScreen = useCallback((next) => {
    screenRef.current = next;
    setScreen(next);
  }, []);

  const getGame = useCallback(() => {
    if (!gameRef.current) {
      const g = createGame({ pad, save: saveRef.current });
      applySavedToGame(g, saveRef.current);
      gameRef.current = g;
    }
    return gameRef.current;
  }, [pad]);

  // Menu/garage music only plays while an unlocked audio context exists on a menu-type screen.
  // taxiAudio.setMusic restarts its loop when called, so only call it when the desired state flips.
  const syncMusic = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) { musicOnRef.current = false; return; }
    const s = saveRef.current.settings || {};
    audio.setEnabled(!!s.sound);
    const want = !!(s.sound && s.music && audio.isUnlocked() && MUSIC_SCREENS.has(screenRef.current));
    if (want !== musicOnRef.current) {
      musicOnRef.current = want;
      audio.setMusic(want);
    }
  }, []);

  useEffect(() => { syncMusic(); }, [screen, save, syncMusic]);

  const commitSave = useCallback((next) => {
    const clean = persistSave(next);
    const g = getGame();
    g.save = clean;
    saveRef.current = clean;
    applySavedToGame(g, clean);
    setSave(clean);
    syncMusic();
    return clean;
  }, [getGame, syncMusic]);

  // The session earns and spends on g.save while driving: bring wallet + fuel back to the page before the page
  // changes the save, otherwise a stale copy would wipe the money earned since the day began.
  const pullSave = useCallback(() => {
    const g = getGame();
    g.save = persistSave({ ...g.save, fuel: g.fuel });
    saveRef.current = g.save;
    setSave(g.save);
  }, [getGame]);

  // Leaving a running day for the menus still counts as finishing it (career, fuel, wallet).
  const closeDay = useCallback(() => {
    const g = getGame();
    if (g.day.ended || !(g.day.elapsed > 0)) return;
    endDay(g);
    pullSave();
  }, [getGame, pullSave]);

  const clearInputs = useCallback(() => {
    const g = gameRef.current;
    if (!g) return;
    g.keys.clear();
    resetPad(pad);
    resetInput(g);
  }, [pad]);

  const doRequestTilt = useCallback(async (selectControl) => {
    const g = getGame();
    const D = typeof window !== 'undefined' ? window.DeviceOrientationEvent : undefined;
    if (!D) {
      setTiltStatus('denied');
      return;
    }
    let outcome = 'granted';
    if (typeof D.requestPermission === 'function') {
      try { outcome = await D.requestPermission(); } catch { outcome = 'denied'; }
    }
    if (outcome === 'granted') {
      setTiltStatus('granted');
      g.calibrateTilt = true;
      if (selectControl) {
        const cur = saveRef.current;
        commitSave({ ...cur, settings: { ...cur.settings, control: 'tilt' } });
      }
    } else {
      setTiltStatus('denied');
      if (selectControl || saveRef.current.settings.control === 'tilt') {
        const cur = saveRef.current;
        commitSave({ ...cur, settings: { ...cur.settings, control: 'buttons' } });
      }
    }
  }, [commitSave, getGame]);

  const calibrateTilt = useCallback(() => {
    getGame().calibrateTilt = true;
  }, [getGame]);

  const handleSettingsChange = useCallback((patch) => {
    if (!patch) return;
    if (patch.control === 'tilt') {
      doRequestTilt(true);
      return;
    }
    const g = getGame();
    const cur = saveRef.current;
    const clean = commitSave({ ...cur, settings: { ...cur.settings, ...patch } });
    const scene = sceneRef.current;
    const audio = audioRef.current;
    if (scene && patch.camera) scene.setCameraMode(clean.settings.camera);
    if (scene && patch.quality) scene.setQuality(screenQuality(clean.settings.quality, coarse));
    if (audio && patch.sound !== undefined) audio.setEnabled(!!clean.settings.sound);
    if (patch.vibrate !== undefined) g.vibrateOn = !!clean.settings.vibrate;
  }, [coarse, commitSave, doRequestTilt, getGame]);

  const unlockAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.isUnlocked() && audio.unlock()) syncMusic();
  }, [syncMusic]);

  const horn = useCallback(() => {
    unlockAudio();
    const audio = audioRef.current;
    if (audio) audio.horn();
  }, [unlockAudio]);

  // Begin a working day in the city that is already loaded into the game (g.city).
  const startShift = useCallback(() => {
    const g = getGame();
    const audio = audioRef.current;
    const scene = sceneRef.current;
    if (audio) {
      audio.unlock();
      audio.setEnabled(!!saveRef.current.settings.sound);
    }
    applySavedToGame(g, saveRef.current);
    const s = saveRef.current.settings;
    if (scene) {
      scene.setCameraMode(s.camera);
      scene.setQuality(screenQuality(s.quality, coarse));
      scene.setPaint(saveRef.current.paint);
      scene.setMode('play');
      scene.setRing(null);
      scene.setArrow(null);
      scene.passengerHide();
    }
    g.touchActive = touch;
    g.pad = pad;
    if (g.tiltSeen) {
      g.tiltZero = g.tiltGamma;
      g.calibrateTilt = false;
    } else {
      g.tiltZero = 0;
      g.calibrateTilt = true;
    }
    resetPad(pad);
    startDay(g);
    g.trafficCount = trafficCount(s.quality, coarse);
    if (scene) scene.initTraffic(g.trafficCount, { x: g.car.x, z: g.car.z });
    mapRef.current = makeMapState(g);
    setMapVisible(true);
    setHud(makeHud(g, tRef.current, langRef.current));
    goScreen('playing');
    syncMusic();
  }, [coarse, getGame, goScreen, pad, syncMusic, touch]);

  const pause = useCallback(() => {
    if (screenRef.current !== 'playing') return;
    clearInputs();
    pullSave();
    const audio = audioRef.current;
    if (audio) {
      audio.setEngine({ speed: 0, throttle: 0, boost: false, active: false });
      audio.setSkid(0);
    }
    goScreen('paused');
  }, [clearInputs, goScreen, pullSave]);

  const resume = useCallback(() => {
    if (screenRef.current !== 'paused') return;
    const g = getGame();
    clearInputs();
    g.gamepad = pollGamepad();
    const scene = sceneRef.current;
    if (scene) scene.setMode('play');
    setHud(makeHud(g, tRef.current, langRef.current));
    goScreen('playing');
  }, [clearInputs, getGame, goScreen]);

  // Load a city (fetching its baked OpenStreetMap file once), switch the world to it and start driving.
  const pickCity = useCallback(async (id) => {
    const g = getGame();
    const from = screenRef.current;
    setCityError(null);
    setCityLoading(id);
    try {
      const city = await loadCity(id, { base: import.meta.env.BASE_URL || '/' });
      if (screenRef.current !== from) { setCityLoading(null); return; } // the player went back meanwhile
      setCity(g, city);
      setCityLoading(null);
      startShift();
    } catch (err) {
      console.error('[king-taxi] city load failed', err);
      setCityLoading(null);
      setCityError(id);
    }
  }, [getGame, startShift]);

  // A new day starts in a town: there are no passengers on the motorway.
  const newShift = useCallback(() => {
    const g = getGame();
    if (g.city.kind === 'autobahn') pickCity(g.homeCity);
    else startShift();
  }, [getGame, pickCity, startShift]);

  const openCities = useCallback(() => {
    closeDay();
    setCityError(null);
    const scene = sceneRef.current;
    if (scene) scene.setMode('showroom');
    goScreen('cities');
  }, [closeDay, goScreen]);

  // Feierabend: end the working day and show the summary.
  const finishDay = useCallback(() => {
    const g = getGame();
    clearInputs();
    endDay(g);
    const next = g.save;
    saveRef.current = next;
    setSave(next);
    setLastResult({ summary: g.summary, wallet: next.coins });
    setHud(null);
    resetPad(pad);
    goScreen('results');
  }, [clearInputs, getGame, goScreen, pad]);

  const tow = useCallback(() => {
    const g = getGame();
    if (screenRef.current !== 'playing' || g.fuel > 0) return;
    requestTow(g);
    saveRef.current = g.save;
    setSave(g.save);
  }, [getGame]);

  const goMenu = useCallback(() => {
    const g = getGame();
    const scene = sceneRef.current;
    const audio = audioRef.current;
    clearInputs();
    closeDay();
    g.offer = null;
    g.route = null;
    g.routeTarget = null;
    g.nav = null;
    g.hold = 0;
    g.holdActive = false;
    g.spawnTimer = 0;
    g.day.trip = null;
    g.mapVisible = false;
    setMapVisible(false);
    setHud(null);
    if (audio) {
      audio.setEngine({ speed: 0, throttle: 0, boost: false, active: false });
      audio.setSkid(0);
    }
    if (scene) {
      scene.setRing(null);
      scene.setArrow(null);
      scene.passengerHide();
      scene.setMode('showroom');
    }
    goScreen('menu');
  }, [clearInputs, closeDay, getGame, goScreen]);

  const openGarage = useCallback((from = 'menu') => {
    originRef.current = from;
    clearInputs();
    getGame();
    const scene = sceneRef.current;
    if (scene) scene.setMode('showroom');
    goScreen('garage');
  }, [clearInputs, getGame, goScreen]);

  const closeGarage = useCallback(() => {
    const from = originRef.current;
    const scene = sceneRef.current;
    const g = getGame();
    if (from === 'paused') {
      if (scene) scene.setMode('play');
      setHud(makeHud(g, tRef.current, langRef.current));
      goScreen('paused');
    } else if (from === 'results') {
      goScreen('results');
    } else {
      if (scene) scene.setMode('showroom');
      goScreen('menu');
    }
  }, [getGame, goScreen]);

  const openSettings = useCallback((from = 'menu') => {
    originRef.current = from;
    clearInputs();
    goScreen('settings');
  }, [clearInputs, goScreen]);

  const closeSettings = useCallback(() => {
    const from = originRef.current;
    if (from === 'paused') {
      const g = getGame();
      setHud(makeHud(g, tRef.current, langRef.current));
      goScreen('paused');
    } else {
      goScreen('menu');
    }
  }, [getGame, goScreen]);


  const handleUpgrade = useCallback((kind) => {
    const g = getGame();
    const res = buyUpgrade(saveRef.current, kind);
    if (!res.ok) return { ok: false, reason: res.reason, cost: res.cost };
    const clean = commitSave(res.save);
    if (kind === 'nitro') refillNitro(g.car, clean.upgrades);
    else g.car.nitroLeft = Math.min(g.car.nitroLeft, g.nitroCap);
    return { ok: true, cost: res.cost };
  }, [commitSave, getGame]);

  const handlePaint = useCallback((colorId) => {
    const res = buyPaint(saveRef.current, colorId);
    if (!res.ok) return { ok: false, reason: res.reason, cost: res.cost };
    const clean = commitSave(res.save);
    const scene = sceneRef.current;
    if (scene) scene.setPaint(clean.paint);
    return { ok: true, cost: res.cost || 0 };
  }, [commitSave]);

  const cycleCamera = useCallback(() => {
    pullSave();
    const cur = saveRef.current;
    const next = nextCamera(cur.settings.camera);
    const clean = commitSave({ ...cur, settings: { ...cur.settings, camera: next } });
    const scene = sceneRef.current;
    if (scene) scene.setCameraMode(clean.settings.camera);
  }, [commitSave, pullSave]);

  const toggleMap = useCallback(() => {
    const g = getGame();
    const next = !g.mapVisible;
    g.mapVisible = next;
    setMapVisible(next);
  }, [getGame]);

  const reload = useCallback(() => {
    try { window.location.reload(); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    actionsRef.current = {
      pause, resume, restart: finishDay, newShift, startShift, cycleCamera, horn, toggleMap, goMenu,
      openGarage, closeGarage, openSettings, closeSettings, openCities, unlockAudio, tow,
    };
  });

  // ---------------------------------------------------------------- boot + frame loop
  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let last = 0;
    let lastHud = 0;
    let frameErrors = 0;
    let travelBusy = false;
    const g = getGame();
    let scene = null;
    let audio = null;

    async function boot() {
      try {
        const models = await loadTaxiModels((done, total) => {
          if (!cancelled) setProgress({ done, total });
        });
        if (cancelled) return;
        const canvas = canvasRef.current;
        const wrap = wrapRef.current;
        if (!canvas || !wrap) return;
        scene = createTaxiScene({
          canvas, models, lowPower: coarse,
          onHonk: () => { const a = audioRef.current; if (a) a.horn(); },
        });
        audio = createTaxiAudio();
        sceneRef.current = scene;
        audioRef.current = audio;
        g.scene = scene;
        g.audio = audio;
        scene.setCity(g.city);
        // dev-only QA hook: lets browser tests read the live session (never shipped in production builds)
        if (import.meta.env.DEV && typeof window !== 'undefined') window.__kingTaxi = g;

        const s = saveRef.current.settings;
        scene.setPaint(saveRef.current.paint);
        scene.setCameraMode(s.camera);
        scene.setQuality(screenQuality(s.quality, coarse));
        audio.setEnabled(!!s.sound);
        scene.resize(wrap.clientWidth, wrap.clientHeight);
        goScreen('menu');

        const loop = (now) => {
          if (cancelled) return;
          raf = requestAnimationFrame(loop);
          const rawDt = Math.min(0.1, Math.max(0, (now - last) / 1000));
          last = now;
          g.gamepad = pollGamepad();
          try {
            if (screenRef.current === 'playing') {
              stepPlaying(g, rawDt);
              // driving off the map: load the motorway / the next city, then continue the day there
              if (g.travel && !travelBusy) {
                travelBusy = true;
                const req = g.travel;
                loadCity(req.to, { base: import.meta.env.BASE_URL || '/' })
                  .then((next) => {
                    if (cancelled || g.travel !== req) return;
                    arriveCity(g, next);
                    scene.initTraffic(g.trafficCount || 0, { x: g.car.x, z: g.car.z });
                    mapRef.current = makeMapState(g);
                  })
                  .catch((err) => {
                    console.error('[king-taxi] travel failed', err);
                    g.travel = null; // stay where we are
                    g.car.vx = -g.car.vx;
                    g.car.vz = -g.car.vz;
                  })
                  .finally(() => { travelBusy = false; });
              }
              audio.setEngine({
                speed: g.car.speed, throttle: g.input.gas,
                boost: !!g.input.nitro && g.car.nitroLeft > 0, active: true,
              });
              audio.setSkid(g.input.handbrake && Math.abs(g.car.speed) > 4 ? 1 : 0);
              scene.frame(rawDt, {
                car: g.car, signalTime: g.signalTime,
                braking: g.input.brake > 0.05 && g.car.speed > 0.3,
              });
              mapRef.current = makeMapState(g);
              if (now - lastHud >= 80) {
                lastHud = now;
                setHud(makeHud(g, tRef.current, langRef.current));
              }
            } else if (scene.mode === 'showroom') {
              audio.setEngine({ speed: 0, throttle: 0, boost: false, active: false });
              audio.setSkid(0);
              scene.frame(rawDt, {});
            } else {
              scene.frame(0, { car: g.car, signalTime: g.signalTime, braking: false });
            }
          } catch (err) {
            // log the first error in full, then only every 300th so a broken frame cannot flood the console
            if (frameErrors++ % 300 === 0) console.error(`[king-taxi] frame error (x${frameErrors})`, err);
          }
        };
        last = performance.now();
        raf = requestAnimationFrame(loop);
      } catch (err) {
        console.error('[king-taxi] init error', err);
        if (!cancelled) setLoadError(err && err.message ? err.message : 'init');
      }
    }
    boot();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (sceneRef.current) {
        try { sceneRef.current.dispose(); } catch { /* already disposed */ }
        sceneRef.current = null;
      }
      if (audioRef.current) {
        try { audioRef.current.dispose(); } catch { /* already closed */ }
        audioRef.current = null;
      }
      audio = null;
      scene = null;
      g.scene = null;
      g.audio = null;
      musicOnRef.current = false;
    };
  }, [coarse, getGame, goScreen]);

  // ---------------------------------------------------------------- keyboard + window blur
  useEffect(() => {
    const dropControls = () => {
      clearInputs();
      if (screenRef.current === 'playing') actionsRef.current.pause();
    };

    const onKeyDown = (e) => {
      const g = gameRef.current;
      if (!g) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const A = actionsRef.current;
      const scr = screenRef.current;
      const typing = isTypingTarget(e.target);

      if (e.code === 'Escape') {
        if (e.repeat) return;
        if (scr === 'playing') { e.preventDefault(); A.pause(); }
        else if (scr === 'paused') { e.preventDefault(); A.resume(); }
        else if (scr === 'garage') { e.preventDefault(); A.closeGarage(); }
        else if (scr === 'settings') { e.preventDefault(); A.closeSettings(); }
        else if (scr === 'cities') { e.preventDefault(); A.goMenu(); }
        else if (scr === 'results') { e.preventDefault(); A.goMenu(); }
        return;
      }

      if (scr === 'playing') {
        if (GAME_KEYS.has(e.code)) {
          if (typing) return;
          g.keys.add(e.code);
          if (!e.repeat) A.unlockAudio();
          if (PREVENT_KEYS.has(e.code)) e.preventDefault();
          return;
        }
        if (e.repeat) return;
        if (e.code === 'KeyP') { e.preventDefault(); A.pause(); }
        else if (e.code === 'KeyR') { e.preventDefault(); A.pause(); } // restart is confirmed from the pause menu
        else if (e.code === 'KeyC') A.cycleCamera();
        else if (e.code === 'KeyH') A.horn();
        else if (e.code === 'KeyM') A.toggleMap();
        else if (e.code === 'KeyT') A.tow();
        return;
      }

      if (scr === 'paused') {
        if (e.repeat) return;
        if (e.code === 'KeyP') { e.preventDefault(); A.resume(); }
        else if (e.code === 'KeyR') A.restart();
        return;
      }

      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        if (e.repeat || typing) return;
        if (isInteractive(e.target) || isInteractive(document.activeElement)) return;
        if (scr === 'menu') { e.preventDefault(); A.openCities(); }
        else if (scr === 'results') { e.preventDefault(); A.newShift(); }
        else if (scr === 'paused') { e.preventDefault(); A.resume(); }
      }
    };

    const onKeyUp = (e) => {
      const g = gameRef.current;
      if (!g) return;
      g.keys.delete(e.code);
      if (GAME_KEYS.has(e.code) && screenRef.current === 'playing' && PREVENT_KEYS.has(e.code)) e.preventDefault();
    };

    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') dropControls();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', dropControls);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', dropControls);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clearInputs]);

  // ---------------------------------------------------------------- tilt sensor
  useEffect(() => {
    const onOrient = (e) => {
      const g = gameRef.current;
      if (!g) return;
      const gamma = e && e.gamma;
      if (!Number.isFinite(gamma)) return;
      g.tiltGamma = gamma;
      g.tiltSeen = true;
      if (g.calibrateTilt) {
        g.tiltZero = gamma;
        g.calibrateTilt = false;
      }
      setTiltStatus((prev) => (prev === 'granted' ? prev : 'granted'));
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, []);

  // ---------------------------------------------------------------- resize / orientation
  useEffect(() => {
    const onResize = () => {
      setPortrait(isPortraitViewport());
      const scene = sceneRef.current;
      const wrap = wrapRef.current;
      if (scene && wrap) scene.resize(wrap.clientWidth, wrap.clientHeight);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && wrapRef.current) {
      ro = new ResizeObserver(onResize);
      ro.observe(wrapRef.current);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      if (ro) ro.disconnect();
    };
  }, []);

  const langDir = rtl ? 'rtl' : 'ltr';
  const cls = `game ${rtl ? 'is-rtl' : 'is-ltr'}${touch ? ' is-touch' : ''}`;

  return (
    <div className={cls} dir="ltr" ref={wrapRef} data-screen={screen} onPointerDownCapture={unlockAudio}>
      <canvas ref={canvasRef} className="game-canvas" aria-label={t('game.taxi.title')} />

      {hud && (screen === 'playing' || screen === 'paused') ? (
        <TaxiHud
          snap={hud}
          mapRef={mapRef}
          mapSize={mapSizeFor(coarse)}
          touch={touch}
          portrait={portrait}
          rtl={rtl}
          t={t}
          lang={lang}
          controlsVisible={screen === 'playing'}
          mapVisible={mapVisible}
          onPause={pause}
          onCamera={cycleCamera}
          onHorn={horn}
          onToggleMap={toggleMap}
          onTow={tow}
        />
      ) : null}

      {screen === 'playing' && touch ? (
        <GameTouchPad
          pad={pad}
          control={save.settings.control}
          autoGas={!!save.settings.autoGas}
          t={t}
          tiltStatus={tiltStatus}
          onRequestTilt={() => { doRequestTilt(false); }}
          onCalibrate={calibrateTilt}
        />
      ) : null}

      {screen === 'loading' ? (
        <LoadingScreen t={t} lang={lang} progress={progress} error={loadError} onRetry={reload} />
      ) : null}

      {screen === 'menu' ? (
        <MenuScreen
          t={t}
          lang={lang}
          save={save}
          onStart={openCities}
          onGarage={() => openGarage('menu')}
          onSettings={() => openSettings('menu')}
          onLang={onLang}
        />
      ) : null}

      {screen === 'cities' ? (
        <CityScreen
          t={t}
          lang={lang}
          current={save.city}
          loading={cityLoading}
          error={cityError}
          onPick={pickCity}
          onBack={goMenu}
        />
      ) : null}

      {screen === 'garage' ? (
        <GarageScreen
          t={t}
          lang={lang}
          save={save}
          onUpgrade={handleUpgrade}
          onPaint={handlePaint}
          onBack={closeGarage}
          onStart={openCities}
        />
      ) : null}

      {screen === 'settings' ? (
        <SettingsScreen
          t={t}
          lang={lang}
          save={save}
          onChange={handleSettingsChange}
          onBack={closeSettings}
          onLang={onLang}
          tiltStatus={tiltStatus}
          onRequestTilt={() => { doRequestTilt(false); }}
          onCalibrate={calibrateTilt}
        />
      ) : null}


      {screen === 'paused' ? (
        <PauseScreen
          t={t}
          lang={lang}
          onResume={resume}
          onRestart={finishDay}
          onGarage={() => openGarage('paused')}
          onSettings={() => openSettings('paused')}
          onMenu={goMenu}
        />
      ) : null}

      {screen === 'results' && lastResult ? (
        <DaySummaryScreen
          t={t}
          lang={lang}
          summary={lastResult.summary}
          wallet={lastResult.wallet}
          onAgain={newShift}
          onCities={openCities}
          onGarage={() => openGarage('results')}
          onMenu={goMenu}
        />
      ) : null}

      {touch && portrait && screen === 'playing' ? (
        <div className="rotate-overlay" role="status" dir={langDir}>
          <span className="rotate-icon" aria-hidden="true"><IconRotate size={26} /></span>
          <div className="rotate-text">
            <strong>{t('taxi.rotate.title')}</strong>
            <span>{t('taxi.rotate.sub')}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
