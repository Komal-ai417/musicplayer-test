/* ============================================================
   Static wiring assertions for docs/equalizer.js.

   Ensures the MediaElementSource is wired into the preamp and
   filter chain, the <audio> element is only captured once the
   AudioContext is running, and toggling the EQ off flattens
   gains without suspending or closing the shared context.
   ============================================================ */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.resolve(__dirname, '../../docs/equalizer.js'), 'utf8');

describe('equalizer graph wiring', () => {
  it('connects the media element source into the filter chain', () => {
    // source must feed the preamp node
    expect(src).toContain('eqSource.connect(eqPreampNode)');
  });

  it('captures the audio element only AFTER the context is confirmed running', () => {
    const waitPos = src.indexOf('await eqWaitRunning(ctx');
    const capturePos = src.indexOf('createMediaElementSource');
    expect(waitPos).toBeGreaterThan(-1);
    expect(capturePos).toBeGreaterThan(-1);
    expect(waitPos).toBeLessThan(capturePos);
  });

  it('never suspends or closes the shared context when switching the EQ off', () => {
    // the OFF path must only flatten gains; suspend()/close() on the
    // shared context would stall the captured element
    expect(src).not.toMatch(/eqCtx\.suspend\(\)/);
    expect(src).not.toMatch(/eqCtx\.close\(\)/);
  });

  it('revives a suspended context even while the EQ is off', () => {
    // pointerdown resume must not be gated on eqState.on
    const pd = src.match(/document\.addEventListener\('pointerdown'[\s\S]*?\}, true\);/);
    expect(pd).not.toBeNull();
    expect(pd[0]).not.toContain('eqState.on');
  });
});
