// src/components/TaxiHud.jsx — in-shift HUD: minimap, clock + cash, passenger card, speed/nitro, toasts.
// Layout is physical (LTR): map top-left, clock top-centre, passenger top-right, speed bottom-right.
import { useEffect, useRef } from 'react';
import { formatDec, formatNum, formatTime } from '../i18n/dict.js';
import { drawMinimap } from '../game/taxiMinimap.js';
import {
  IconCamera, IconCoin, IconFlag, IconHorn, IconKeyboard, IconMap, IconNitro, IconPassenger, IconPause, IconTime,
} from './TaxiIcons.jsx';

function Minimap({ mapRef, size, hidden, label }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    canvas.width = Math.max(1, Math.round(size * dpr));
    canvas.height = Math.max(1, Math.round(size * dpr));
    let raf = 0;
    const loop = () => {
      const st = mapRef.current;
      if (st) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawMinimap(ctx, size, st);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [mapRef, size]);
  return (
    <canvas
      ref={canvasRef}
      className={`hud-map-canvas ${hidden ? 'is-hidden' : ''}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={label}
    />
  );
}

function PassengerCard({ snap, t, lang, rtl }) {
  const { offer, trip } = snap;
  if (!trip && !offer) return null;
  const dir = rtl ? 'rtl' : 'ltr';
  if (trip) {
    const pat = Math.max(0, Math.min(1, trip.patience));
    const patClass = pat > 0.5 ? 'is-good' : pat > 0.22 ? 'is-mid' : 'is-bad';
    return (
      <section className="hud-card hud-passenger" dir={dir} aria-live="polite">
        <header className="hud-card-head">
          <span className="hud-card-avatar"><IconPassenger size={20} /></span>
          <div className="hud-card-titles">
            <span className="hud-card-kicker">{t('taxi.hud.passenger')}</span>
            <strong className="hud-card-name">{trip.name}</strong>
          </div>
          {trip.combo > 1.05 ? (
            <span className="hud-combo">{t('taxi.hud.combo', { n: formatDec(trip.combo, lang, 1) })}</span>
          ) : null}
        </header>
        <div className="hud-card-row">
          <span className="hud-card-label"><IconFlag size={16} /> {t('taxi.hud.destination')}</span>
          <span className="hud-card-value">{trip.dest}</span>
        </div>
        <div className="hud-card-row">
          <span className="hud-card-label">{t('taxi.hud.expectedFare')}</span>
          <span className="hud-card-fare"><IconCoin size={16} /> {formatNum(trip.paid, lang)}</span>
        </div>
        {trip.dist != null ? (
          <div className="hud-nav-pill">
            <span className="hud-nav-arrow" aria-hidden="true" />
            <span>{t('taxi.hud.distance', { m: formatNum(trip.dist, lang) })}</span>
          </div>
        ) : null}
        <div className="hud-patience">
          <div className="hud-patience-head">
            <span>{t('taxi.hud.patience')}</span>
            <div className="hud-bar"><span className={`hud-bar-fill ${patClass}`} style={{ width: `${pat * 100}%` }} /></div>
          </div>
        </div>
      </section>
    );
  }
  const holding = offer.holding > 0;
  const holdPct = Math.max(0, Math.min(1, offer.holding / offer.holdTime));
  return (
    <section className="hud-card hud-passenger" dir={dir} aria-live="polite">
      <header className="hud-card-head">
        <span className="hud-card-avatar"><IconPassenger size={20} /></span>
        <div className="hud-card-titles">
          <span className="hud-card-kicker">{t('taxi.hud.goToPickup')}</span>
          <strong className="hud-card-name">{offer.name}</strong>
        </div>
        <span className={`hud-ring-dot is-${offer.category}`} title={t('taxi.hud.destination')} />
      </header>
      <div className="hud-card-row">
        <span className="hud-card-label"><IconFlag size={16} /> {t('taxi.hud.destination')}</span>
        <span className="hud-card-value">{offer.dest}</span>
      </div>
      <div className="hud-card-row">
        <span className="hud-card-label">{t('taxi.hud.expectedFare')}</span>
        <span className="hud-card-fare"><IconCoin size={16} /> {formatNum(offer.fare, lang)}</span>
      </div>
      {holding ? (
        <div className="hud-hold">
          <div className="hud-patience-head">
            <span>{t('taxi.pickup.hold', { s: formatDec(offer.holding, lang, 1) })}</span>
          </div>
          <div className="hud-bar"><span className="hud-bar-fill is-good" style={{ width: `${holdPct * 100}%` }} /></div>
        </div>
      ) : (
        <>
          <div className="hud-card-hint">
            <span>{t('taxi.hud.pickupHint')}</span>
            {offer.dist != null ? <span className="hud-dist">{t('taxi.hud.distance', { m: formatNum(offer.dist, lang) })}</span> : null}
          </div>
          {offer.patience != null ? (
            <div className="hud-patience">
              <div className="hud-patience-head">
                <span>{t('taxi.hud.patience')}</span>
                <div className="hud-bar">
                  <span
                    className={`hud-bar-fill ${offer.patience > 0.5 ? 'is-good' : offer.patience > 0.22 ? 'is-mid' : 'is-bad'}`}
                    style={{ width: `${offer.patience * 100}%` }}
                  />
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export default function TaxiHud({
  snap, mapRef, mapSize, touch, portrait, rtl, t, lang,
  controlsVisible, mapVisible, onPause, onCamera, onHorn, onToggleMap,
}) {
  const timeLeft = snap.timeLeft;
  const low = timeLeft <= 10;
  const nitroPct = snap.nitroCap > 0 ? Math.max(0, Math.min(1, snap.nitroLeft / snap.nitroCap)) : 0;
  const nitroReady = snap.nitroLeft >= 1;
  const speedNum = formatNum(Math.abs(Math.round(snap.speedKmh || 0)), lang);
  const speedUnit = t('taxi.hud.speed', { n: '' }).trim();
  const textDir = rtl ? 'rtl' : 'ltr';

  return (
    <div className={`hud ${touch ? 'is-touch' : ''} ${portrait ? 'is-portrait' : ''}`} dir="ltr">
      <div className="hud-left">
        <div className="hud-map">
          <Minimap mapRef={mapRef} size={mapSize} hidden={!mapVisible} label={t('taxi.hud.map')} />
        </div>
        {controlsVisible ? (
          <div className="hud-mini-row">
            <button type="button" className="hud-mini-btn" data-hud="pause" onClick={onPause} aria-label={t('taxi.hud.pause')} title={t('taxi.hud.pause')}>
              <IconPause size={20} />
            </button>
            <button type="button" className="hud-mini-btn" data-hud="camera" onClick={onCamera} aria-label={t('taxi.hud.camera')} title={t('taxi.hud.camera')}>
              <IconCamera size={20} />
            </button>
            <button type="button" className="hud-mini-btn" data-hud="horn" onClick={onHorn} aria-label={t('taxi.touch.horn')} title={t('taxi.touch.horn')}>
              <IconHorn size={20} />
            </button>
            <button type="button" className={`hud-mini-btn ${mapVisible ? 'is-on' : ''}`} data-hud="map" onClick={onToggleMap} aria-label={t('taxi.hud.map')} title={t('taxi.hud.map')}>
              <IconMap size={20} />
            </button>
          </div>
        ) : null}
      </div>

      <div className="hud-top" dir={textDir}>
        <div className={`hud-pill hud-clock ${low ? 'is-low' : ''}`} data-hud="clock">
          <IconTime size={22} />
          <span className="hud-pill-label">{t('taxi.hud.time')}</span>
          <strong className="hud-pill-value">{formatTime(timeLeft, lang)}</strong>
        </div>
        <div className="hud-pill hud-money" data-hud="money">
          <IconCoin size={22} />
          <span className="hud-pill-label">{t('taxi.hud.money')}</span>
          <strong className="hud-pill-value">{formatNum(snap.money, lang)}</strong>
        </div>
        {snap.daily ? <span className="hud-daily-badge">{t('taxi.daily.badge')}</span> : null}
      </div>

      <PassengerCard snap={snap} t={t} lang={lang} rtl={rtl} />

      <div className="hud-speed" data-hud="speed">
        <div className="hud-speed-main">
          <span className="hud-speed-num">{speedNum}</span>
          <span className="hud-speed-unit">{speedUnit}</span>
        </div>
        <div className={`hud-nitro ${nitroReady ? 'is-ready' : ''}`}>
          <IconNitro size={16} />
          <span className="hud-nitro-label">{t('taxi.hud.nitro')}</span>
          <div className="hud-nitro-track"><span className="hud-nitro-fill" style={{ width: `${nitroPct * 100}%` }} /></div>
        </div>
      </div>

      {snap.toasts && snap.toasts.length ? (
        <div className="hud-toasts" dir={textDir} aria-live="polite">
          {snap.toasts.map((toast) => (
            <div key={toast.id} className={`hud-toast is-${toast.kind || 'info'}`}>{toast.text}</div>
          ))}
        </div>
      ) : null}

      {!touch ? (
        <div className="hud-keys" dir={textDir}>
          <IconKeyboard size={18} />
          <span>{t('taxi.settings.keys')}</span>
        </div>
      ) : null}

      {touch && portrait ? (
        <div className="hud-rotate" dir={textDir}>{t('taxi.rotate.title')}</div>
      ) : null}
    </div>
  );
}
