/**
 * Colorful AI voice orb visualizer.
 * Multiple color blobs merge, breathe, and pulse in response to audio.
 * Inspired by Siri, ElevenLabs, and orb-ui aesthetics.
 */

interface Blob {
  angle: number;       // orbital position
  speed: number;       // angular velocity
  radius: number;      // blob radius
  offset: number;      // distance from center
  color: string;       // HSL color string
  hue: number;         // base hue for shifting
  phase: number;       // animation phase offset
}

export class Visualizer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private w: number;
  private h: number;
  private animId = 0;
  private smoothOutput = 0;
  private smoothInput = 0;
  private time = 0;
  private blobs: Blob[];
  private getLevel: () => { input: number; output: number };

  constructor(
    canvas: HTMLCanvasElement,
    getLevel: () => { input: number; output: number },
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.w = canvas.width;
    this.h = canvas.height;
    this.getLevel = getLevel;

    // Create color blobs — vibrant palette
    this.blobs = [
      { angle: 0,     speed: 0.008,  radius: 90,  offset: 50, color: '', hue: 280,  phase: 0 },     // purple
      { angle: 1.2,   speed: 0.012,  radius: 85,  offset: 55, color: '', hue: 210,  phase: 0.5 },   // blue
      { angle: 2.5,   speed: 0.006,  radius: 80,  offset: 45, color: '', hue: 330,  phase: 1.0 },   // pink
      { angle: 3.8,   speed: 0.010,  radius: 75,  offset: 60, color: '', hue: 170,  phase: 1.5 },   // teal
      { angle: 5.0,   speed: 0.009,  radius: 70,  offset: 40, color: '', hue: 30,   phase: 2.0 },   // orange
      { angle: 0.6,   speed: 0.014,  radius: 65,  offset: 35, color: '', hue: 250,  phase: 2.5 },   // indigo
    ];
  }

  start(): void {
    const draw = () => {
      this.animId = requestAnimationFrame(draw);
      this.render();
    };
    draw();
  }

  stop(): void {
    cancelAnimationFrame(this.animId);
    this.ctx.clearRect(0, 0, this.w, this.h);
  }

  private render(): void {
    const ctx = this.ctx;
    const cx = this.w / 2;
    const cy = this.h / 2;
    const { input, output } = this.getLevel();

    // Respond to whichever is louder — mic input (user speaking) or agent output
    this.smoothOutput += (output - this.smoothOutput) * 0.12;
    this.smoothInput += (input - this.smoothInput) * 0.15;
    const outputLevel = this.outputLevelToVisualLevel(this.smoothOutput);
    const inputLevel = this.outputLevelToVisualLevel(this.smoothInput) * 0.6; // gentler for mic
    const level = Math.max(outputLevel, inputLevel, 0.05); // minimum idle pulse

    this.time += 0.016; // ~60fps timestep

    // Clear
    ctx.clearRect(0, 0, this.w, this.h);

    // Draw outer glow
    this.drawGlow(ctx, cx, cy, level);

    // Draw merged color blobs
    this.drawBlobs(ctx, cx, cy, level);

    // Glass overlay for depth
    this.drawGlassOverlay(ctx, cx, cy, level);
  }

  private outputLevelToVisualLevel(output: number): number {
    const db = output > 0.001 ? Math.max(-60, 20 * Math.log10(output)) : -60;
    return Math.min(1, Math.max(0, (db + 60) / 60));
  }

  private drawGlow(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    level: number,
  ): void {
    const glowRadius = 130 + level * 40;
    const alpha = 0.12 + level * 0.15;

    // Outer colored glow
    const glow = ctx.createRadialGradient(cx, cy, glowRadius * 0.3, cx, cy, glowRadius);
    glow.addColorStop(0, `rgba(140, 100, 255, ${alpha})`);
    glow.addColorStop(0.4, `rgba(80, 160, 255, ${alpha * 0.6})`);
    glow.addColorStop(0.7, `rgba(255, 100, 200, ${alpha * 0.3})`);
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');

    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  private drawBlobs(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    level: number,
  ): void {
    ctx.save();

    // Clip to main circle
    const mainRadius = 120 + level * 25;
    ctx.beginPath();
    ctx.arc(cx, cy, mainRadius, 0, Math.PI * 2);
    ctx.clip();

    // Dark base fill
    ctx.fillStyle = '#0a0a14';
    ctx.fill();

    // Additive blending for vibrant color mixing
    ctx.globalCompositeOperation = 'lighter';

    for (const blob of this.blobs) {
      // Update blob position
      blob.angle += blob.speed * (1 + level * 3);

      // Organic wobble
      const wobbleX = Math.sin(this.time * 0.7 + blob.phase) * 15;
      const wobbleY = Math.cos(this.time * 0.5 + blob.phase * 1.3) * 15;

      // Audio-reactive offset — blobs spread out when loud
      const dynamicOffset = blob.offset * (1 + level * 0.8);
      const bx = cx + Math.cos(blob.angle) * dynamicOffset + wobbleX;
      const by = cy + Math.sin(blob.angle) * dynamicOffset + wobbleY;

      // Audio-reactive size — blobs grow when loud
      const dynamicRadius = blob.radius * (1 + level * 0.5);

      // Shift hue slightly over time
      const hue = blob.hue + Math.sin(this.time * 0.3 + blob.phase) * 20;
      const saturation = 80 + level * 20;
      const lightness = 45 + level * 15;

      // Radial gradient for each blob
      const grad = ctx.createRadialGradient(bx, by, 0, bx, by, dynamicRadius);
      grad.addColorStop(0, `hsla(${hue}, ${saturation}%, ${lightness}%, ${0.7 + level * 0.3})`);
      grad.addColorStop(0.5, `hsla(${hue}, ${saturation}%, ${lightness * 0.7}%, ${0.3 + level * 0.2})`);
      grad.addColorStop(1, `hsla(${hue}, ${saturation}%, ${lightness * 0.4}%, 0)`);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(bx, by, dynamicRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawGlassOverlay(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    level: number,
  ): void {
    const mainRadius = 120 + level * 25;

    // Subtle ring border
    ctx.beginPath();
    ctx.arc(cx, cy, mainRadius, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.08 + level * 0.06})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Top specular highlight
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, mainRadius, 0, Math.PI * 2);
    ctx.clip();

    const hlX = cx - mainRadius * 0.15;
    const hlY = cy - mainRadius * 0.35;
    const hlGrad = ctx.createRadialGradient(hlX, hlY, 0, hlX, hlY, mainRadius * 0.7);
    hlGrad.addColorStop(0, `rgba(255, 255, 255, ${0.12 + level * 0.05})`);
    hlGrad.addColorStop(0.3, 'rgba(255, 255, 255, 0.03)');
    hlGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = hlGrad;
    ctx.fillRect(0, 0, this.w, this.h);

    ctx.restore();
  }
}
