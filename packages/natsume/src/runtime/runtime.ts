import { EffectBehaviors } from './effect-behaviors.js';
import { NatsumeAnimator } from './animator-handle.js';
import type {
  ScriptDeclaration,
  ScriptFieldResolver,
  ScriptFieldType,
  ScriptFieldValue,
} from './script-fields.js';
export type { ScriptDeclaration, ScriptFieldType, ScriptFieldValue } from './script-fields.js';
import {
  AuthoredCamera,
  copyCameraEnvironment,
  type CameraEnvironment,
} from '../rendering/camera-environment.js';
import { CameraClearMesh } from '../rendering/camera-clear.js';
import { NatsumeDirector } from './director-handle.js';
import type { AnimationUpdateOptions } from './simulation.js';
import type { ParticleSnapshot } from './particle-snapshot.js';
import { canvasSortingRank } from '../rendering/canvas-sorting.js';
import { createSpriteMasks } from './sprite-masks.js';
import { createUIRenderers } from './ui-renderers.js';
import { spriteMaterial } from '../rendering/sprite-material.js';
import { copyCanvasEnvironment, type CanvasEnvironment } from '../rendering/canvas-environment.js';
import { spriteTextureKey } from '../rendering/sprite-texture.js';
import { spriteGeometry } from '../rendering/sprite-geometry.js';
import { MeshRendererT as MeshRendererDefinition } from '../format/generated/noa/ir/mesh-renderer.js';
import type { SpriteRendererT } from '../format/generated/noa/ir/sprite-renderer.js';
import { SceneMesh, sceneMaterialPasses } from '../rendering/scene-mesh.js';
import { copyRenderEnvironment, type RenderEnvironment } from '../rendering/render-environment.js';
import { materialSupport } from '../rendering/material-support.js';
import { resolveSourceMaterial } from '../rendering/source-material.js';
import { defaultParticleMips } from '../rendering/default-particle.js';
import { decodeExrPixels, isOpenExr } from '../loader/exr-pixels.js';
import { assertSupport } from './support-checks.js';
import type { MeshRendererT } from '../format/generated/noa/ir/mesh-renderer.js';
import type { MeshFilterT } from '../format/generated/noa/ir/mesh-filter.js';
import type { AnimationEventHandler, NatsumeAnimationEvent } from './animation-events.js';
import type { AnimationTarget } from './simulation.js';
import { rendererCanPlay } from './animation.js';
import { rendererVertexStride, particleMaterialSlots } from '../rendering/mesh-selection.js';
import { ensureMaterialPipe } from '../rendering/material-pipe.js';
import { Alignment } from '../format/generated/noa/ir/alignment.js';
import {
  BufferImageSource,
  CompressedSource,
  Container,
  ImageSource,
  Rectangle,
  Texture,
  type WebGLRenderer,
} from 'pixi.js';
import { mat4 } from 'gl-matrix';
import { check } from '../errors.js';
import type { EffectPack, DeepReadonly as R } from '../pack.js';
import type { ParticleRendererT } from '../format/generated/noa/ir/particle-renderer.js';
import type { MaterialT } from '../format/generated/noa/ir/material.js';
import type { CustomComponentT } from '../format/generated/noa/ir/custom-component.js';
import type { ScriptIdentityT } from '../format/generated/noa/ir/script-identity.js';
import { ComponentData } from '../format/generated/noa/ir/component-data.js';
import { ColorSpace } from '../format/generated/noa/ir/color-space.js';
import { AddressMode } from '../format/generated/noa/ir/address-mode.js';
import { FilterMode } from '../format/generated/noa/ir/filter-mode.js';
import { RenderMode } from '../format/generated/noa/ir/render-mode.js';
import { ParticleMesh, type SourceColorSpace } from '../rendering/particle-mesh.js';
import { Simulation, type SimulationOptions } from './simulation.js';
import type { SceneNode } from './scene.js';
import { copyEnvironment, type ParticleEnvironment } from '../rendering/particle-environment.js';
import { TrailMesh } from '../rendering/trail-mesh.js';
import {
  checkCompatibility,
  NatsumeCompatibilityError,
  type CompatibilityReport,
} from './compatibility.js';

/** Fields to change in a host environment; undefined removes an optional field. */
export type EnvironmentPatch<T> = { readonly [K in keyof T]?: T[K] | undefined };

export interface InstanceOptions extends SimulationOptions {
  /** Host gravity, view, fog and depth inputs; required for Unity legacy particle materials. */
  readonly particleEnvironment?: ParticleEnvironment;
  /** Inputs required by source scene material programs. */
  readonly renderEnvironment?: RenderEnvironment;
  readonly sourceColorSpace?: SourceColorSpace;
  /** Column-major affine transform into Pixi local coordinates, including clip-depth Z. */
  readonly displayMatrix?: ArrayLike<number>;
}
export interface EffectBehavior {
  onEnable?(): void;
  onDisable?(): void;
  /** Before animation and simulation; receives the requested frame delta. */
  beforeUpdate?(deltaSeconds: number): void;
  /** After simulation; receives the time actually advanced. */
  update?(deltaSeconds: number): void;
  /** After update and field notifications, before rendering; receives the requested frame delta. */
  lateUpdate?(deltaSeconds: number): void;
  destroy?(): void;
}
export type EffectBehaviorFactory = (context: {
  readonly effect: EffectInstance;
}) => EffectBehavior;
export interface BehaviorHandle {
  readonly enabled: boolean;
  readonly removed: boolean;
  setEnabled(enabled: boolean): void;
  /** Idempotent; disables and destroys this behavior. */
  remove(): void;
}
export interface ScriptBehavior extends EffectBehavior {
  /** Receives the final changed field value after an effect operation, before drawing. */
  onAnimatedField?(name: string, value: ScriptFieldValue): void;
  /** Timeline ITimeControl lifecycle; callbacks receive clip-local seconds. */
  onControlTimeStart?(): void;
  onControlTime?(seconds: number): void;
  onControlTimeStop?(): void;
  /** Receives StopAction.Callback from a particle system on this node. */
  onParticleSystemStopped?(event: import('./particle-stopped.js').ParticleSystemStoppedEvent): void;
  /** Receives source messages from the Animator on this node; return true when handled. */
  onAnimationEvent?: AnimationEventHandler;
}
export interface ScriptContext {
  readonly effect: EffectInstance;
  readonly node: NatsumeNode;
  readonly component: R<CustomComponentT>;
  /** Live per-instance values of declared fields; reset to serialized values on restart. */
  readonly fields: Readonly<Record<string, ScriptFieldValue>>;
}
export type ScriptFactory = (context: ScriptContext) => ScriptBehavior;
export type ScriptIdentity = Pick<R<ScriptIdentityT>, 'assembly' | 'namespace' | 'className'>;
function scriptKey(s: ScriptIdentity): string {
  return JSON.stringify([s.assembly, s.namespace, s.className]);
}
interface TextureLease {
  promise: Promise<Texture>;
  refs: number;
  pixels: number;
  bitmap?: ImageBitmap;
}

/** Translation in effect-container local units, after the display matrix. */
export interface RenderOffset {
  readonly x: number;
  readonly y: number;
}

/** A node of an effect instance. Views are cached per instance. */
export class NatsumeNode {
  constructor(
    private readonly effect: EffectInstance,
    private readonly node: SceneNode,
  ) {}
  /** Node ID from the package. */
  get id(): number {
    return this.node.id;
  }
  /** Node name from the package. */
  get name(): string {
    return this.node.name;
  }
  /** Own active flag. */
  get active(): boolean {
    return this.node.active;
  }
  /** True when this node and all its ancestors are active. */
  get activeInHierarchy(): boolean {
    return this.node.activeInHierarchy;
  }
  /** Unity-space world transform as a copy; excludes render offsets. */
  get worldMatrix(): Float32Array {
    return Float32Array.from(this.node.worldMatrix);
  }
  /** Origin of the world transform in effect.container local coordinates; excludes render offsets. */
  get containerPosition(): RenderOffset {
    const world = this.node.worldMatrix;
    return this.effect.worldToContainer([world[12]!, world[13]!, world[14]!]);
  }
  /** Parent within this instance; undefined for an entry root. */
  get parent(): NatsumeNode | undefined {
    return this.node.parent ? this.effect.getNode(this.node.parent.id) : undefined;
  }
  /** Own render offset as a copy, excluding ancestor offsets. */
  get renderOffset(): RenderOffset {
    return { x: this.node.renderOffsetX, y: this.node.renderOffsetY };
  }
  /**
   * Translates this node's renderers and descendants; ancestor offsets add.
   * Applies immediately, survives restart, and leaves simulation and depth unchanged.
   * @param offset Finite effect-local coordinates, or null to clear this node's offset.
   * @throws NatsumeError after destruction completes or if coordinates are not finite.
   */
  setRenderOffset(offset: RenderOffset | null): void {
    this.effect.setNodeRenderOffset(this.node, offset);
  }
  /** Sets the node active flag immediately; a playing animation may overwrite it on the next fixed step. */
  setActive(active: boolean): void {
    this.effect.setNodeActive(this.id, active);
  }
}

/** One playing effect: simulation state, a Pixi container, animation handles and host behaviors. */
export class EffectInstance {
  private cameraEnvironment: CameraEnvironment | undefined;
  private readonly cameraPasses = new Map<
    number,
    { camera: AuthoredCamera; container: Container; clear: CameraClearMesh; cursor: number }
  >();
  private readonly cameraOrder: number[] = [];
  private readonly meshCameras = new Map<ParticleMesh | SceneMesh, number>();
  private buildingCamera: number | undefined;
  private readonly directorHandles = new Map<number, NatsumeDirector>();
  private readonly animatorHandles = new Map<number, NatsumeAnimator>();
  readonly container = new Container({ label: 'Natsume effect' });
  private readonly canvasPassOrder = new Map<number, number>();
  private readonly auxiliaryMeshes: SceneMesh[] = [];
  private readonly meshes: (ParticleMesh | SceneMesh)[] = [];
  private readonly passOrder = new Map<ParticleMesh | SceneMesh, number>();
  private readonly materialOrder: Map<number, number>;
  private readonly contentBox = new Float64Array(4);
  private readonly meshBox = new Float64Array(4);
  private readonly matrix = mat4.fromValues(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0.001, 0, 0, 0, 0, 1);
  private readonly nodeViews = new Map<number, NatsumeNode>();
  private readonly behaviors: EffectBehaviors;
  private readonly eventHandlers = new Set<AnimationEventHandler>();
  private readonly collisionHandlers = new Set<
    (event: import('./particle-physics.js').ParticleCollisionEvent) => void
  >();
  private readonly stoppedHandlers = new Set<
    (event: import('./particle-stopped.js').ParticleSystemStoppedEvent) => void
  >();
  private readonly triggerHandlers = new Set<
    (event: import('./particle-physics.js').ParticleTriggerEvent) => void
  >();
  private readonly missingReceivers = new Set<string>();
  private updating = false;
  private eventRevision = 0;
  private dispatchingEvent = false;
  private disposed = false;
  private destroying = false;
  private colorSpace: SourceColorSpace;
  private environment: ParticleEnvironment | undefined;
  private renderEnvironment: RenderEnvironment | undefined;
  private canvasEnvironment: CanvasEnvironment | undefined;
  /** @hidden */
  constructor(
    /** @internal */ readonly simulation: Simulation,
    private readonly runtime: NatsumeRuntime,
    private readonly releaseTextures: () => void,
    options: InstanceOptions,
  ) {
    this.behaviors = new EffectBehaviors(
      this,
      simulation,
      (identity) => runtime.getScriptFactory(identity),
      runtime.scriptErrors,
    );
    simulation.onAnimationEvent = (event) => this.dispatchAnimationEvent(event);
    simulation.onParticleSystemStopped = (event) =>
      this.dispatchParticleEvent(
        event,
        this.stoppedHandlers,
        event.systemId,
        'PARTICLE_STOP_EVENT_ERROR',
        this.behaviors.stoppedReceivers(event),
      );
    simulation.onParticleCollision = (event) =>
      this.dispatchParticleEvent(
        event,
        this.collisionHandlers,
        event.systemId,
        'PARTICLE_COLLISION_EVENT_ERROR',
      );
    simulation.onParticleTrigger = (event) =>
      this.dispatchParticleEvent(
        event,
        this.triggerHandlers,
        event.systemId,
        'PARTICLE_TRIGGER_EVENT_ERROR',
      );
    simulation.onControlTime = (nodeId, phase, seconds, isCurrent) =>
      this.behaviors.controlTime(nodeId, phase, seconds, isCurrent);
    this.materialOrder = new Map(simulation.pack.document.materials.map((m, i) => [m.id, i]));
    this.environment = copyEnvironment(options.particleEnvironment);
    this.renderEnvironment = copyRenderEnvironment(options.renderEnvironment);
    this.canvasEnvironment = copyCanvasEnvironment(options.canvasEnvironment);
    this.cameraEnvironment = copyCameraEnvironment(options.cameraEnvironment);
    for (const component of simulation.pack.components) {
      if (component.dataType !== ComponentData.Camera) continue;
      const node = simulation.scene.nodes.get(component.nodeId);
      if (!node) continue;
      const camera = new AuthoredCamera(
        component.id,
        node,
        simulation.bindings.cameras.get(component.id)!,
      );
      const container = new Container({ label: `Natsume camera ${component.id}` });
      const clear = new CameraClearMesh(camera, simulation.pack);
      container.addChild(clear);
      this.container.addChild(container);
      this.cameraPasses.set(component.id, { camera, container, clear, cursor: 1 });
      this.cameraOrder.push(component.id);
    }
    this.cameraOrder.sort(
      (a, b) =>
        this.cameraPasses.get(a)!.camera.definition.order -
        this.cameraPasses.get(b)!.camera.definition.order,
    );
    this.colorSpace =
      options.sourceColorSpace ??
      (simulation.pack.document.colorContext?.projectColorSpace === ColorSpace.Linear
        ? 'linear'
        : 'gamma');
    check(
      this.colorSpace === 'gamma' || this.colorSpace === 'linear',
      'HOST',
      'Unknown source color space',
    );
    this.syncLayoutBounds();
    if (options.displayMatrix) this.setDisplayMatrix(options.displayMatrix);
    if (
      simulation.pack.document.colorContext?.projectColorSpace === ColorSpace.Unspecified &&
      !options.sourceColorSpace
    )
      simulation.diagnostics.push({
        code: 'DEFAULT_COLOR_SPACE',
        message: 'Source project color space is absent; Gamma is the editable default.',
      });
  }
  /** True after destroy(). */
  get destroyed(): boolean {
    return this.disposed;
  }
  /** Package layout size, or undefined when the entry has none. */
  get layoutSize() {
    return this.simulation.scene.layoutSize;
  }
  /** Playback state: idle, playing, paused, draining or stopped. */
  get state() {
    return this.simulation.state;
  }
  /** Number of live particles across all systems. */
  get particleCount(): number {
    return this.simulation.particleCount;
  }
  /** Copy of the non-fatal diagnostics collected so far, including preflight warnings. */
  get diagnostics() {
    return this.simulation.diagnostics.slice();
  }
  /** Source project color space; defaults to 'gamma' when the package does not record one. */
  get sourceColorSpace(): SourceColorSpace {
    return this.colorSpace;
  }
  /** Simulated time in seconds. */
  get time(): number {
    return this.simulation.time;
  }
  /** Copy of the column-major matrix that maps Unity world coordinates to container coordinates. */
  get displayMatrix(): Float32Array {
    return Float32Array.from(this.matrix);
  }
  /** Entry point this instance plays: source ID, name and root node IDs. */
  get entry(): { readonly id: number; readonly name: string; readonly roots: readonly number[] } {
    this.assertAlive();
    const { id, name, roots } = this.simulation.entry;
    return { id, name: String(name ?? ''), roots: [...roots] };
  }
  /** Live nodes of the entry hierarchy, parents before children. */
  get nodes(): readonly NatsumeNode[] {
    this.assertAlive();
    return this.simulation.scene.ordered.flatMap((node) => {
      const view = this.getNode(node.id);
      return view ? [view] : [];
    });
  }
  /** Particle systems of the entry; Timeline-controlled systems cannot be started with playParticleSystem. */
  get particleSystems(): readonly {
    readonly id: number;
    readonly nodeId: number;
    readonly timelineControlled: boolean;
  }[] {
    this.assertAlive();
    return [...this.simulation.emitters.values()].map((emitter) => ({
      id: emitter.id,
      nodeId: emitter.node.id,
      timelineControlled: emitter.timelineControlled,
    }));
  }
  /** Nodes with allocated renderers, including renderers that animations can enable; unique per node. */
  get renderedNodes(): readonly NatsumeNode[] {
    this.assertAlive();
    return [...new Set(this.meshes.map((mesh) => mesh.node.id))].flatMap((id) => {
      const node = this.getNode(id);
      return node ? [node] : [];
    });
  }
  private assertAlive(): void {
    check(!this.disposed, 'DISPOSED', 'Effect instance has been destroyed');
  }
  /** Sets the source project color space. */
  setSourceColorSpace(value: SourceColorSpace): void {
    this.assertAlive();
    check(value === 'gamma' || value === 'linear', 'HOST', 'Unknown color space');
    this.colorSpace = value;
    this.render();
  }
  /** Replaces the display area used by authored cameras. Source projection parameters stay package-owned. */
  setCameraEnvironment(value: CameraEnvironment): void {
    this.assertAlive();
    const copy = copyCameraEnvironment(value)!;
    check(
      copy.mainCameraId === undefined || this.cameraPasses.has(copy.mainCameraId),
      'HOST',
      'Unknown main Camera',
    );
    this.simulation.scene.setCameraEnvironment(copy);
    this.cameraEnvironment = copy;
    this.render();
  }
  /** Returns an independent copy of the current camera environment, if one was provided. */
  getCameraEnvironment(): CameraEnvironment | undefined {
    this.assertAlive();
    return copyCameraEnvironment(this.cameraEnvironment);
  }
  /** Returns an independent copy of the current particle environment; host objects remain borrowed. */
  getParticleEnvironment(): ParticleEnvironment | undefined {
    this.assertAlive();
    return copyEnvironment(this.environment);
  }
  /** Returns an independent copy of the current render environment, if one was provided. */
  getRenderEnvironment(): RenderEnvironment | undefined {
    this.assertAlive();
    return copyRenderEnvironment(this.renderEnvironment);
  }
  /** Returns an independent copy of the current canvas environment, if one was provided. */
  getCanvasEnvironment(): CanvasEnvironment | undefined {
    this.assertAlive();
    return copyCanvasEnvironment(this.canvasEnvironment);
  }
  /** Merges fields into the current camera environment with the same validation as the setter. */
  updateCameraEnvironment(patch: EnvironmentPatch<CameraEnvironment>): void {
    this.setCameraEnvironment({ ...this.getCameraEnvironment(), ...patch } as CameraEnvironment);
  }
  /** Merges fields into the current particle environment; undefined removes a field, fog stays required. */
  updateParticleEnvironment(patch: EnvironmentPatch<ParticleEnvironment>): void {
    const next = { ...this.getParticleEnvironment(), ...patch };
    check(next.fog !== undefined, 'HOST', 'particleEnvironment.fog is required');
    this.setParticleEnvironment(next as ParticleEnvironment);
  }
  /** Merges fields into the current render environment, replacing sortingLayers as a whole. */
  updateRenderEnvironment(patch: EnvironmentPatch<RenderEnvironment>): void {
    this.setRenderEnvironment({ ...this.getRenderEnvironment(), ...patch } as RenderEnvironment);
  }
  /** Merges fields into the current canvas environment, replacing displays as a whole. */
  updateCanvasEnvironment(patch: EnvironmentPatch<CanvasEnvironment>): void {
    this.setCanvasEnvironment({ ...this.getCanvasEnvironment(), ...patch } as CanvasEnvironment);
  }
  /** Replaces particle environment inputs. Host depth textures remain borrowed. */
  setParticleEnvironment(value: ParticleEnvironment): void {
    this.assertAlive();
    const next = copyEnvironment(value);
    const gravity = [...this.simulation.emitters.values()].map(
      (emitter) => [emitter, emitter.resolveEnvironment(next)] as const,
    );
    for (const mesh of this.meshes) {
      if (!(mesh instanceof ParticleMesh)) continue;
      const definition = mesh.definition;
      const requiresViewPosition =
        (definition.mode === RenderMode.StretchedBillboard && definition.freeformStretching) ||
        (definition.alignment === Alignment.Facing &&
          definition.mode !== RenderMode.HorizontalBillboard &&
          definition.mode !== RenderMode.VerticalBillboard);
      check(
        !requiresViewPosition || this.meshCameras.has(mesh) || next?.viewPosition,
        'HOST',
        'Facing alignment and Freeform stretch require particleEnvironment.viewPosition',
      );
    }
    this.environment = next;
    for (const [emitter, value] of gravity) {
      emitter.gravity = value;
      emitter.environment = next;
    }
    for (const mesh of this.meshes) mesh.environment = next;
    this.render();
  }
  /** Replaces material inputs and fallback sorting ranks; invalid or missing required values preserve the instance. */
  setRenderEnvironment(value: RenderEnvironment): void {
    this.assertAlive();
    const next = copyRenderEnvironment(value);
    for (const canvas of this.simulation.scene.canvases.values())
      check(
        canvasSortingRank(this.simulation.pack, canvas.sortingLayerId, next) !== undefined,
        'HOST',
        'Canvas requires a sorting layer rank in renderEnvironment.sortingLayers',
      );
    for (const mesh of this.meshes)
      assertSupport(
        materialSupport(
          mesh.materialDefinition,
          this.simulation.pack,
          next,
          mesh instanceof SceneMesh && mesh.uiSortGroup !== undefined,
        ),
      );
    this.renderEnvironment = next;
    for (const mesh of this.meshes) {
      mesh.renderEnvironment = next;
      if (mesh instanceof SceneMesh && mesh.canvasSortingLayerId !== undefined)
        mesh.definition.sortingLayerRank = canvasSortingRank(
          this.simulation.pack,
          mesh.canvasSortingLayerId,
          next,
        )!;
    }
    this.render();
  }
  /** Replaces display sizes and view matrices; invalid inputs preserve the current environment. */
  setCanvasEnvironment(value: CanvasEnvironment): void {
    this.assertAlive();
    const next = copyCanvasEnvironment(value)!;
    this.simulation.scene.setCanvasEnvironment(next);
    this.canvasEnvironment = next;
    this.render();
  }
  /** Projects a Unity world point into effect.container local coordinates with the display matrix. */
  worldToContainer(point: readonly [number, number, number]): RenderOffset {
    this.assertAlive();
    check(
      point?.length === 3 && point.every(Number.isFinite),
      'HOST',
      'World point requires three finite coordinates',
    );
    const m = this.matrix;
    return {
      x: m[0]! * point[0] + m[4]! * point[1] + m[8]! * point[2] + m[12]!,
      y: m[1]! * point[0] + m[5]! * point[1] + m[9]! * point[2] + m[13]!,
    };
  }
  /** Current root scale: the scale of the virtual parent above the entry roots. */
  get rootScale(): number {
    this.assertAlive();
    return this.simulation.scene.rootScale;
  }
  /**
   * Replaces the `rootScale` option on a live instance, as changing a parent's localScale in Unity.
   * Playback continues: time, seed and particle count are kept. Emitter origins, collision planes
   * and Local-space particles (with their trails) follow the new scale, and Hierarchy-scaled sizes
   * change. World-space particles already emitted keep their world positions. Velocities and
   * Local-scaling sizes are unchanged. Rescaling is not emitter travel, so it emits no
   * distance-based particles and adds no inherited velocity. Render offsets are container units
   * and stay as set. Screen Canvases ignore the scale. The same value is a no-op.
   * @throws NatsumeError if the scale is not a positive finite number, or after destruction.
   */
  setRootScale(scale: number): void {
    this.assertAlive();
    this.simulation.setRootScale(scale);
    this.render();
  }
  /** Sets the display matrix: 16 finite column-major values, affine. */
  setDisplayMatrix(matrix: ArrayLike<number>): void {
    this.assertAlive();
    check(
      matrix.length === 16 && Array.from(matrix).every(Number.isFinite),
      'HOST',
      'Display matrix requires 16 finite values',
    );
    check(
      matrix[3] === 0 && matrix[7] === 0 && matrix[11] === 0 && matrix[15] === 1,
      'CAPABILITY',
      'Initial display transform supports affine matrices',
    );
    mat4.copy(this.matrix, matrix as mat4);
    this.render();
  }
  /**
   * Bounds of what the instance currently draws, as of the last update or setter call, in
   * `container` local coordinates: after the display matrix and including node render offsets.
   * Particles contribute the axis-aligned extent of their rendered quads or meshes, so particle
   * size (including rootScale and Hierarchy scaling), billboard rotation and stretching count,
   * but the box is not tight around a rotated shape; shader-side minSize/maxSize clamps are not
   * applied. Trails, package meshes and sprites contribute the axis-aligned box of their local
   * bounding box. Hidden or inactive renderers, renderers without a color pass (None, ShadowsOnly)
   * and systems without live particles contribute nothing.
   * @param out Rectangle to fill instead of allocating a new one.
   * @returns The bounds, or null when nothing is drawn, such as before play or once all particles died.
   */
  getContentBounds(out: Rectangle = new Rectangle()): Rectangle | null {
    this.assertAlive();
    const box = this.contentBox,
      own = this.meshBox;
    box[0] = box[1] = Infinity;
    box[2] = box[3] = -Infinity;
    for (const mesh of this.meshes) {
      if (!mesh.visible || mesh.parent?.visible === false) continue;
      if (mesh instanceof ParticleMesh) own.set(mesh.contentBounds);
      else {
        own[0] = own[1] = Infinity;
        own[2] = own[3] = -Infinity;
        mesh.accumulateContentBounds(own);
      }
      if (!(own[0]! <= own[2]! && own[1]! <= own[3]!)) continue;
      box[0] = Math.min(box[0]!, own[0]! + mesh.position.x);
      box[1] = Math.min(box[1]!, own[1]! + mesh.position.y);
      box[2] = Math.max(box[2]!, own[2]! + mesh.position.x);
      box[3] = Math.max(box[3]!, own[3]! + mesh.position.y);
    }
    if (!(box[0]! <= box[2]! && box[1]! <= box[3]!)) return null;
    out.x = box[0]!;
    out.y = box[1]!;
    out.width = box[2]! - box[0]!;
    out.height = box[3]! - box[1]!;
    return out;
  }
  /** Copies live particles in Unity world units. IDs remain valid until death or restart. */
  getParticles(systemId: number): readonly ParticleSnapshot[] {
    this.assertAlive();
    return this.simulation.getParticles(systemId);
  }
  /**
   * Restarts emission after play(), retaining live particles; includes descendants by default.
   * Inactive nodes remain inactive. Timeline-controlled systems cannot be started directly.
   */
  playParticleSystem(systemId: number, options: { readonly withChildren?: boolean } = {}): void {
    this.assertAlive();
    this.simulation.playParticleSystem(systemId, options);
    this.render();
  }
  /** Triggers a source sub-emitter slot for one live particle, or all live particles when omitted. */
  emitSubEmitter(systemId: number, slot: number, particleId?: number): void {
    this.assertAlive();
    this.simulation.emitSubEmitter(systemId, slot, particleId);
    this.render();
  }
  /** Copies the system job order for the next fixed step. Undefined restores stable scheduling; restart retains it. */
  setSubEmitterUpdateOrder(order: readonly number[] | undefined): void {
    this.assertAlive();
    this.simulation.setSubEmitterUpdateOrder(order);
  }
  /** Returns the node view for a package node ID, or undefined if it is not part of this instance. */
  getNode(id: number): NatsumeNode | undefined {
    this.assertAlive();
    const node = this.simulation.scene.nodes.get(id);
    if (!node || node.destroyed) return;
    let view = this.nodeViews.get(id);
    if (!view) {
      view = new NatsumeNode(this, node);
      this.nodeViews.set(id, view);
    }
    return view;
  }
  /** Attaches host logic without requiring a serialized script. Enabled immediately; retained on restart. */
  addBehavior(factory: EffectBehaviorFactory): BehaviorHandle {
    this.assertAlive();
    return this.behaviors.add(factory);
  }
  /** Sets the node immediately; a playing animation may overwrite it on the next fixed step. */
  setNodeActive(id: number, active: boolean): void {
    this.assertAlive();
    this.simulation.setNodeActive(id, active);
    this.behaviors.syncActivation();
    this.render();
  }
  /** Starts playback, honoring the package's auto-play settings. */
  play(): void {
    this.assertAlive();
    this.simulation.play();
    if (this.disposed) return;
    this.behaviors.restore();
    this.behaviors.syncActivation();
    this.render();
  }
  /** Freezes simulation and frame callbacks. */
  pause(): void {
    this.eventRevision++;
    this.assertAlive();
    this.simulation.pause();
  }
  /** Stops emission. 'drain' lets live particles finish; 'clear' removes them immediately. */
  stop(mode: 'drain' | 'clear' = 'drain'): void {
    this.eventRevision++;
    this.assertAlive();
    this.simulation.stop(mode);
    this.render();
  }
  /** Restores package initial values and starts again; handles and host behaviors are kept. */
  restart(): void {
    this.eventRevision++;
    this.assertAlive();
    this.simulation.restart();
    if (this.disposed) return;
    this.behaviors.restore();
    this.behaviors.syncActivation();
    this.render();
  }
  /** Restarts a state by ID or name, applying its initial sample and source speed / cycle offset. */
  playAnimatorState(animatorId: number, state: string | number, layer = 0): void {
    this.eventRevision++;
    this.assertAlive();
    this.simulation.applyAnimatorState(animatorId, state, true, layer);
    if (this.disposed) return;
    this.behaviors.syncActivation();
    this.render();
  }
  /** Returns a typed controller handle for an Animator component ID. */
  getAnimator(animatorId: number): NatsumeAnimator {
    this.assertAlive();
    let handle = this.animatorHandles.get(animatorId);
    if (!handle) {
      handle = new NatsumeAnimator(this.simulation.getAnimator(animatorId), () =>
        this.assertAlive(),
      );
      this.animatorHandles.set(animatorId, handle);
    }
    return handle;
  }
  /** Returns an instance-owned PlayableDirector handle by component ID. */
  getDirector(directorId: number): NatsumeDirector {
    this.assertAlive();
    let handle = this.directorHandles.get(directorId);
    if (!handle) {
      handle = new NatsumeDirector(
        this.simulation.getDirector(directorId),
        () => this.assertAlive(),
        () => {
          if (this.disposed) return;
          this.simulation.scene.update();
          this.behaviors.syncActivation();
          this.render();
        },
      );
      this.directorHandles.set(directorId, handle);
    }
    return handle;
  }
  /** Higher priorities write later. Applies next fixed step; retained across state changes and restart. */
  setAnimationPriority(target: AnimationTarget, priority: number): void {
    this.assertAlive();
    this.simulation.setAnimationPriority(target, priority);
  }
  /** Subscribes to source animation messages. Returns an idempotent unsubscribe function. */
  onAnimationEvent(handler: AnimationEventHandler): () => void {
    this.assertAlive();
    check(typeof handler === 'function', 'HOST', 'Animation event handler must be a function');
    this.eventHandlers.add(handler);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }
  /** Subscribes to StopAction.Callback after the system and descendants drain. */
  onParticleSystemStopped(
    handler: (event: import('./particle-stopped.js').ParticleSystemStoppedEvent) => void,
  ): () => void {
    this.assertAlive();
    check(typeof handler === 'function', 'HOST', 'Particle stop handler must be a function');
    this.stoppedHandlers.add(handler);
    return () => {
      this.stoppedHandlers.delete(handler);
    };
  }
  /** Supplies host visibility for source culling. Defaults to visible; retained across restart. */
  setParticleSystemVisible(systemId: number, visible: boolean): void {
    this.assertAlive();
    this.simulation.setParticleSystemVisible(systemId, visible);
  }
  /** Subscribes to contacts from systems with collision messages enabled. */
  onParticleCollision(
    handler: (event: import('./particle-physics.js').ParticleCollisionEvent) => void,
  ): () => void {
    this.assertAlive();
    check(typeof handler === 'function', 'HOST', 'Particle collision handler must be a function');
    this.collisionHandlers.add(handler);
    return () => {
      this.collisionHandlers.delete(handler);
    };
  }
  /** Subscribes to Trigger Callback actions; collider results follow the source query mode. */
  onParticleTrigger(
    handler: (event: import('./particle-physics.js').ParticleTriggerEvent) => void,
  ): () => void {
    this.assertAlive();
    check(typeof handler === 'function', 'HOST', 'Particle trigger handler must be a function');
    this.triggerHandlers.add(handler);
    return () => {
      this.triggerHandlers.delete(handler);
    };
  }
  private dispatchParticleEvent<T>(
    event: T,
    handlers: ReadonlySet<(event: T) => void>,
    systemId: number,
    code: string,
    receivers: readonly ((event: T) => void)[] = [],
  ): void {
    if (this.disposed || this.dispatchingEvent) return;
    this.dispatchingEvent = true;
    const revision = this.eventRevision;
    const invoke = (handler: (event: T) => void): void => {
      try {
        handler(event);
      } catch (error) {
        this.simulation.diagnostics.push({
          code,
          componentId: systemId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };
    try {
      for (const handler of [...handlers]) {
        if (this.disposed || revision !== this.eventRevision) break;
        if (handlers.has(handler)) invoke(handler);
      }
      for (const receiver of receivers) {
        if (this.disposed || revision !== this.eventRevision) break;
        invoke(receiver);
      }
    } finally {
      this.dispatchingEvent = false;
    }
  }
  private dispatchAnimationEvent(event: NatsumeAnimationEvent): void {
    if (this.disposed || this.dispatchingEvent) return;
    this.dispatchingEvent = true;
    const revision = this.eventRevision;
    let handled = false;
    const invoke = (callback: AnimationEventHandler): void => {
      try {
        handled = callback(event) === true || handled;
      } catch (error) {
        this.simulation.diagnostics.push({
          code: 'ANIMATION_EVENT_ERROR',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };
    try {
      this.behaviors.syncActivation();
      for (const handler of [...this.eventHandlers]) {
        if (this.disposed || revision !== this.eventRevision) break;
        if (this.eventHandlers.has(handler)) invoke(handler);
      }
      for (const receiver of this.behaviors.animationReceivers(event)) {
        if (this.disposed || revision !== this.eventRevision) break;
        invoke(receiver);
      }
      const key = event.clipId + ':' + event.animatorId + ':' + event.name;
      if (
        !this.disposed &&
        revision === this.eventRevision &&
        event.requireReceiver &&
        !handled &&
        !this.missingReceivers.has(key)
      ) {
        this.missingReceivers.add(key);
        this.simulation.diagnostics.push({
          code: 'ANIMATION_EVENT_RECEIVER',
          componentId: event.animatorId,
          message: 'Animation event has no receiver: ' + event.name,
        });
      }
    } finally {
      this.dispatchingEvent = false;
    }
  }
  /** Advances the instance by a host frame delta in seconds (at most 0.25 s is accepted per call). */
  update(seconds: number, clocks?: AnimationUpdateOptions): void {
    this.assertAlive();
    check(
      Number.isFinite(seconds) && seconds >= 0,
      'HOST',
      'Delta time must be finite nonnegative seconds',
    );
    check(
      !this.updating && !this.dispatchingEvent && !this.behaviors.notifyingFields,
      'HOST',
      'Recursive effect update is unsupported',
    );
    this.updating = true;
    try {
      const revision = this.eventRevision;
      const isCurrent = () => !this.disposed && revision === this.eventRevision;
      const frame = this.behaviors.frame();
      this.behaviors.syncActivation();
      if (!isCurrent()) return;
      const runFrame = seconds > 0 && (this.state === 'playing' || this.state === 'draining');
      if (runFrame) frame('beforeUpdate', seconds, isCurrent);
      if (!isCurrent()) return;
      const before = this.simulation.time;
      this.simulation.update(seconds, clocks);
      if (!isCurrent()) return;
      const advanced = this.simulation.time - before;
      this.behaviors.syncActivation();
      if (advanced > 0) frame('update', advanced, isCurrent);
      if (!isCurrent()) return;
      this.behaviors.syncActivation();
      this.behaviors.notifyFields(isCurrent);
      if (!isCurrent()) return;
      if (runFrame) frame('lateUpdate', seconds, isCurrent);
      if (!isCurrent()) return;
      this.behaviors.syncActivation();
      this.render();
    } finally {
      this.updating = false;
    }
  }
  /** @internal Called after render resources are ready for host callbacks. */
  initializeScripts(): void {
    this.behaviors.initialize();
  }
  /** @internal */ addAuxiliaryMesh(mesh: SceneMesh): void {
    this.auxiliaryMeshes.push(mesh);
    if (this.buildingCamera !== undefined) this.meshCameras.set(mesh, this.buildingCamera);
  }
  /** @internal Allocation pass; source geometry buffers are independent between cameras. */
  beginCameraPass(id: number | undefined): void {
    this.buildingCamera = id;
    if (id !== undefined)
      this.cameraPasses.get(id)!.camera.sync(this.cameraEnvironment!, this.simulation.time);
  }
  /** @internal */ cameraParticleEnvironment(
    id: number | undefined,
  ): ParticleEnvironment | undefined {
    return id === undefined
      ? this.environment
      : this.cameraPasses.get(id)!.camera.particleEnvironment(this.environment);
  }
  /** @internal */ addMesh(mesh: ParticleMesh | SceneMesh): void {
    mesh.environment = this.cameraParticleEnvironment(this.buildingCamera);
    mesh.renderEnvironment = this.renderEnvironment;
    if (mesh instanceof SceneMesh && mesh.canvasSortingLayerId !== undefined)
      mesh.definition.sortingLayerRank = canvasSortingRank(
        this.simulation.pack,
        mesh.canvasSortingLayerId,
        this.renderEnvironment,
      )!;
    this.passOrder.set(mesh, this.meshes.length);
    if (
      mesh instanceof SceneMesh &&
      mesh.uiSortGroup !== undefined &&
      !this.canvasPassOrder.has(mesh.uiSortGroup)
    )
      this.canvasPassOrder.set(mesh.uiSortGroup, this.meshes.length);
    this.meshes.push(mesh);
    if (this.buildingCamera !== undefined && !(mesh instanceof SceneMesh && mesh.uiOverlay)) {
      this.meshCameras.set(mesh, this.buildingCamera);
      this.cameraPasses.get(this.buildingCamera)!.container.addChild(mesh);
    } else this.container.addChild(mesh);
  }
  /** @internal */ setNodeRenderOffset(node: SceneNode, offset: RenderOffset | null): void {
    check(!this.disposed || this.destroying, 'DISPOSED', 'Effect instance has been destroyed');
    check(!node.destroyed, 'DISPOSED', 'Node has been destroyed');
    const x = offset === null ? 0 : offset.x,
      y = offset === null ? 0 : offset.y;
    check(
      Number.isFinite(x) && Number.isFinite(y),
      'HOST',
      'Render offset requires finite coordinates',
    );
    if (node.renderOffsetX === x && node.renderOffsetY === y) return;
    node.renderOffsetX = x;
    node.renderOffsetY = y;
    this.syncRenderOffsets();
  }
  private syncRenderOffsets(): void {
    for (const node of this.simulation.scene.ordered) {
      node.inheritedRenderOffsetX = node.renderOffsetX + (node.parent?.inheritedRenderOffsetX ?? 0);
      node.inheritedRenderOffsetY = node.renderOffsetY + (node.parent?.inheritedRenderOffsetY ?? 0);
    }
    for (let pass = 0; pass < 2; pass++)
      for (const mesh of pass === 0 ? this.auxiliaryMeshes : this.meshes) {
        const node = mesh.node;
        mesh.position.set(node.inheritedRenderOffsetX, node.inheritedRenderOffsetY);
      }
  }
  private syncLayoutBounds(): void {
    const size = this.simulation.scene.layoutSize;
    if (!size) return;
    const pivot = this.simulation.scene.nodes.get(this.simulation.entry.roots[0]!)?.rect?.pivot;
    const x = -size.width * (pivot?.x ?? 0.5),
      y = -size.height * (1 - (pivot?.y ?? 0.5));
    const bounds = this.container.boundsArea ?? new Rectangle();
    bounds.x = Math.min(x, x + size.width);
    bounds.y = Math.min(y, y + size.height);
    bounds.width = Math.abs(size.width);
    bounds.height = Math.abs(size.height);
    this.container.boundsArea = bounds;
  }
  private render(): void {
    const revision = this.eventRevision;
    this.behaviors.notifyFields(() => revision === this.eventRevision);
    if (this.disposed) return;
    for (const emitter of this.simulation.emitters.values()) emitter.lights?.sync(emitter);
    this.syncLayoutBounds();
    const scene = this.simulation.scene;
    for (const { camera, container, clear } of this.cameraPasses.values()) {
      const env = this.cameraEnvironment!;
      camera.sync(env, this.simulation.time);
      container.visible =
        camera.node.activeInHierarchy &&
        !!this.simulation.bindings.enabled.get(camera.id) &&
        camera.definition.targetDisplay === env.targetDisplay &&
        camera.viewport[2]! > camera.viewport[0]! &&
        camera.viewport[3]! > camera.viewport[1]!;
      clear.updateClear(this.colorSpace);
    }
    for (let i = 0; i < this.cameraOrder.length; i++) {
      const container = this.cameraPasses.get(this.cameraOrder[i]!)!.container;
      if (this.container.children[i] !== container) this.container.setChildIndex(container, i);
    }
    for (let pass = 0; pass < 2; pass++)
      for (const mesh of pass === 0 ? this.auxiliaryMeshes : this.meshes) {
        const cameraId = this.meshCameras.get(mesh),
          camera = cameraId === undefined ? undefined : this.cameraPasses.get(cameraId)!.camera;
        const root = scene.rootCanvases.get(mesh.node.id);
        const layout = root === undefined ? undefined : scene.canvasLayouts.get(root);
        if (
          (mesh instanceof ParticleMesh || mesh instanceof TrailMesh) &&
          layout &&
          scene.canvases.get(root!)?.mode === 1
        ) {
          mesh.observationMatrix = scene.canvasEnvironmentFor(
            scene.canvases.get(root!),
          )!.mainCamera!.viewMatrix;
        }
        if (camera) {
          if (mesh instanceof ParticleMesh || mesh instanceof TrailMesh)
            mesh.observationMatrix = camera.view;
          mesh.environment = camera.particleEnvironment(this.environment);
        }
        mesh.canvasViewport = camera?.viewport ?? layout?.viewport;
        mesh.sync(camera?.display ?? layout?.display ?? this.matrix, this.colorSpace);
        if (camera && !(mesh.node.source.layerMask & camera.definition.cullingMask))
          mesh.visible = false;
        if (camera && mesh instanceof SceneMesh && mesh.uiSortGroup !== undefined) {
          const canvas = root === undefined ? undefined : scene.canvases.get(root);
          if (canvas?.mode === 1 && scene.canvasCameraId(canvas) !== camera.id)
            mesh.visible = false;
        }
      }
    this.meshes.sort((a, b) => {
      const stage =
        (a instanceof SceneMesh && a.uiOverlay
          ? 2
          : Number(a.materialDefinition.renderQueue > 2500)) -
        (b instanceof SceneMesh && b.uiOverlay
          ? 2
          : Number(b.materialDefinition.renderQueue > 2500));
      if (stage) return stage;
      const layer = a.definition.sortingLayerRank - b.definition.sortingLayerRank;
      const order = a.definition.sortingOrder - b.definition.sortingOrder;
      const queue = a.materialDefinition.renderQueue - b.materialDefinition.renderQueue;
      if (layer || order || queue) return layer || order || queue;
      // Opaque queues group material state before front-to-back distance. Native
      // object IDs are not serialized; declaration order gives stable identities.
      if (a.materialDefinition.renderQueue <= 2500) {
        const material =
          this.materialOrder.get(b.materialDefinition.id)! -
          this.materialOrder.get(a.materialDefinition.id)!;
        if (material) return material;
      }
      const depth =
        a.sortingDepth + a.definition.sortingFudge - (b.sortingDepth + b.definition.sortingFudge);
      const distance = a.materialDefinition.renderQueue <= 2500 ? depth : -depth;
      if (distance) return distance;
      // Keep a Canvas group contiguous before applying hierarchy enter/exit order.
      const groupA = a instanceof SceneMesh ? a.uiSortGroup : undefined;
      const groupB = b instanceof SceneMesh ? b.uiSortGroup : undefined;
      if (groupA !== undefined && groupA === groupB)
        return (a as SceneMesh).uiSequence - (b as SceneMesh).uiSequence;
      if (groupA !== undefined || groupB !== undefined) {
        const first = (group: number | undefined, mesh: ParticleMesh | SceneMesh) =>
          group === undefined ? this.passOrder.get(mesh)! : this.canvasPassOrder.get(group)!;
        return first(groupA, a) - first(groupB, b);
      }
      return this.passOrder.get(a)! - this.passOrder.get(b)!;
    });
    let rootIndex = this.cameraPasses.size;
    for (const pass of this.cameraPasses.values()) pass.cursor = 1;
    for (let i = 0; i < this.meshes.length; i++) {
      const mesh = this.meshes[i]!;
      const id = this.meshCameras.get(mesh);
      const parent = mesh.parent!,
        index = id === undefined ? rootIndex++ : this.cameraPasses.get(id)!.cursor++;
      if (parent.children[index] !== mesh) parent.setChildIndex(mesh, index);
    }
  }
  /** Releases the instance's GPU resources and behaviors. Handles become unusable. */
  destroy(): void {
    this.eventRevision++;
    if (this.disposed) return;
    this.disposed = true;
    this.destroying = true;
    let failure: unknown;
    try {
      this.behaviors.destroy(() => this.simulation.disposeDirectors());
    } catch (error) {
      failure = error;
    }
    this.destroying = false;
    for (const mesh of this.meshes) mesh.destroy();
    for (const mesh of this.auxiliaryMeshes) mesh.destroy();
    for (const { clear, container } of this.cameraPasses.values()) {
      clear.destroy();
      container.destroy();
    }
    this.cameraPasses.clear();
    this.meshCameras.clear();
    this.meshes.length = 0;
    this.passOrder.clear();
    this.canvasPassOrder.clear();
    this.auxiliaryMeshes.length = 0;
    this.simulation.stop('clear');
    this.simulation.subEmitters.clear();
    this.simulation.trails.clear();
    this.simulation.emitters.clear();
    this.nodeViews.clear();
    this.eventHandlers.clear();
    this.collisionHandlers.clear();
    this.triggerHandlers.clear();
    this.stoppedHandlers.clear();
    this.simulation.onParticleSystemStopped = undefined;
    this.simulation.onParticleTrigger = undefined;
    this.simulation.onParticleCollision = undefined;
    this.simulation.onAnimationEvent = undefined;
    this.container.destroy();
    this.releaseTextures();
    this.runtime.forget(this);
    if (failure) throw failure;
  }
}

/** Binds a Pixi WebGL2 renderer. Owns shared textures and Script Bridge registrations. */
export class NatsumeRuntime {
  private readonly instances = new Set<EffectInstance>();
  private readonly textures = new Map<EffectPack, Map<number | string, TextureLease>>();
  private readonly scripts = new Map<string, ScriptFactory>();
  private readonly scriptDeclarations = new Map<string, ScriptDeclaration>();
  private disposed = false;
  /** How errors thrown by host and Bridge callbacks are handled. */
  readonly scriptErrors: 'isolate' | 'throw';
  private retainedPixels = 0;
  constructor(
    readonly renderer: WebGLRenderer,
    options: { scriptErrors?: 'isolate' | 'throw' } = {},
  ) {
    check(
      renderer.context?.webGLVersion === 2,
      'HOST',
      'Natsume requires an initialized Pixi WebGL2 renderer',
    );
    this.scriptErrors = options.scriptErrors ?? 'isolate';
    ensureMaterialPipe(renderer);
  }
  /** Registers host behavior and the exact scalar fields writable by source animation. */
  registerScript(
    identity: ScriptIdentity,
    factory: ScriptFactory,
    declaration: ScriptDeclaration = {},
  ): void {
    check(!this.disposed, 'DISPOSED', 'Runtime has been destroyed');
    check(typeof factory === 'function', 'HOST', 'Script factory must be a function');
    const fields: Record<string, ScriptFieldType> = Object.create(null);
    for (const [name, type] of Object.entries(declaration.animatedFields ?? {})) {
      check(
        name.length > 0 && ['float', 'int', 'bool'].includes(type),
        'HOST',
        'Invalid animated script field declaration',
      );
      fields[name] = type;
    }
    this.scriptDeclarations.set(
      scriptKey(identity),
      Object.freeze({ animatedFields: Object.freeze(fields) }),
    );
    this.scripts.set(scriptKey(identity), factory);
  }
  private scriptFieldResolver(): ScriptFieldResolver {
    const declarations = new Map(this.scriptDeclarations);
    return (component, name) =>
      component.script
        ? declarations.get(scriptKey(component.script))?.animatedFields?.[name]
        : undefined;
  }
  /** @internal */ getScriptFactory(identity: ScriptIdentity): ScriptFactory | undefined {
    return this.scripts.get(scriptKey(identity));
  }
  /** @internal */ forget(instance: EffectInstance): void {
    this.instances.delete(instance);
  }
  /**
   * Checks the selected entry and host inputs without creating an instance or decoding textures.
   * Includes blocking issues and approximation warnings; does not run script factories.
   */
  checkCompatibility(pack: EffectPack, options: InstanceOptions = {}): CompatibilityReport {
    return checkCompatibility(pack, options, {
      disposed: this.disposed,
      maxTextureSize: this.disposed
        ? 0
        : (this.renderer.gl.getParameter(this.renderer.gl.MAX_TEXTURE_SIZE) as number),
      availableTexturePixels: 64 * 1024 * 1024 - this.retainedPixels,
      cachedMaterialIds: new Set(this.textures.get(pack)?.keys()),
      imageBitmapAvailable: typeof createImageBitmap === 'function',
      hasScript: (identity) => !!this.getScriptFactory(identity),
      scriptFields: this.scriptFieldResolver(),
    });
  }
  /**
   * Creates an independent effect after compatibility checks pass.
   * @throws NatsumeCompatibilityError with all preflight issues when configuration is blocked.
   */
  async instantiate(pack: EffectPack, options: InstanceOptions = {}): Promise<EffectInstance> {
    const compatibility = this.checkCompatibility(pack, options);
    if (!compatibility.compatible) throw new NatsumeCompatibilityError(compatibility);
    const environment = copyEnvironment(options.particleEnvironment);
    const renderEnvironment = copyRenderEnvironment(options.renderEnvironment);
    const canvasEnvironment = copyCanvasEnvironment(options.canvasEnvironment);
    const cameraEnvironment = copyCameraEnvironment(options.cameraEnvironment);
    options = {
      ...options,
      ...(environment ? { particleEnvironment: environment } : {}),
      ...(renderEnvironment ? { renderEnvironment } : {}),
      ...(canvasEnvironment ? { canvasEnvironment } : {}),
      ...(cameraEnvironment ? { cameraEnvironment } : {}),
    };
    const simulation = new Simulation(
        pack,
        {
          ...options,
          ...(options.particleEnvironment?.gravity
            ? { gravity: options.particleEnvironment.gravity }
            : {}),
        },
        this.scriptFieldResolver(),
      ),
      releases: (() => void)[] = [];
    const instance = new EffectInstance(
      simulation,
      this,
      () => {
        for (const release of releases) release();
      },
      options,
    );
    try {
      const cameras = pack.components.filter(
        (c) => c.dataType === ComponentData.Camera && simulation.scene.nodes.has(c.nodeId),
      );
      for (const camera of cameras.length ? cameras : [undefined]) {
        instance.beginCameraPass(camera?.id);
        const masks = await createSpriteMasks(pack, simulation, async (material, key) => {
          const lease = this.acquireTexture(pack, material, key);
          releases.push(lease.release);
          const texture = await lease.promise;
          return texture;
        });
        for (const mesh of masks.meshes) instance.addAuxiliaryMesh(mesh);
        check(!this.disposed, 'DISPOSED', 'Runtime has been destroyed');
        const renderers = pack.components
          .filter(
            (c) =>
              rendererCanPlay(pack, c.id, c.enabled) &&
              c.dataType === ComponentData.ParticleRenderer &&
              simulation.scene.nodes.has(c.nodeId),
          )
          .map((c) => ({ id: c.id, data: c.data as R<ParticleRendererT> }));
        renderers.sort(
          (a, b) =>
            a.data.sortingLayerRank - b.data.sortingLayerRank ||
            a.data.sortingOrder - b.data.sortingOrder ||
            a.id - b.id,
        );
        const totalVertices = renderers.reduce((sum, { data }) => {
          const emitter = simulation.emitters.get(data.systemComponentId);
          check(emitter, 'SEMANTIC', 'Renderer system is outside entry');
          const count = rendererVertexStride(data, pack);
          check(count !== undefined, 'SEMANTIC', 'Missing mesh');
          return sum + emitter.main.maxParticles * count * particleMaterialSlots(data).length;
        }, 0);
        check(
          totalVertices * Math.max(1, cameras.length) <= 1_000_000,
          'LIMIT',
          'Instance expanded vertex budget exceeded',
        );
        for (const { id, data } of renderers) {
          const emitter = simulation.emitters.get(data.systemComponentId);
          check(emitter, 'SEMANTIC', 'Renderer system is outside entry');
          for (const slot of particleMaterialSlots(data)) {
            const material =
              simulation.bindings.materials.get(`${id}:${slot}`) ??
              pack.document.materials.find((m) => m.id === data.materials[slot]);
            check(material, 'SEMANTIC', 'Missing material');
            if (!resolveSourceMaterial(pack, material).drawColor) continue;
            const frames = emitter.sheet?.mode === 1 ? emitter.sheet.spriteAssetIds : [];
            const sheetTextures: Texture[] = [];
            for (const frame of frames) {
              const sprite = pack.document.assets.find((a) => a.id === frame)!.sprite!;
              const lease = this.acquireTexture(
                pack,
                spriteMaterial(material, sprite),
                spriteTextureKey(sprite),
              );
              releases.push(lease.release);
              sheetTextures.push(await lease.promise);
            }
            const lease = frames.length ? undefined : this.acquireTexture(pack, material);
            if (lease) releases.push(lease.release);
            const texture = sheetTextures[0] ?? (await lease!.promise);
            check(!this.disposed, 'DISPOSED', 'Runtime was destroyed during instantiation');
            const mesh = new ParticleMesh(
              emitter,
              data,
              material,
              texture,
              pack,
              instance.cameraParticleEnvironment(camera?.id),
              options.renderEnvironment,
              sheetTextures,
            );
            masks.attach(mesh, data);
            mesh.animationEnabled = () => simulation.bindings.enabled.get(id) ?? false;
            instance.addMesh(mesh);
          }
          const trails = simulation.trails.get(emitter.id);
          const trailMaterialId = data.materials[1];
          if (trails && trailMaterialId && data.environment?.castShadows !== 3) {
            const material =
              simulation.bindings.materials.get(`${id}:1`) ??
              pack.document.materials.find((m) => m.id === trailMaterialId)!;
            if (!resolveSourceMaterial(pack, material).drawColor) continue;
            const lease = this.acquireTexture(pack, material);
            releases.push(lease.release);
            const texture = await lease.promise;
            check(!this.disposed, 'DISPOSED', 'Runtime was destroyed during instantiation');
            const mesh = new TrailMesh(trails, data, material, texture, pack);
            masks.attach(mesh, data);
            mesh.animationEnabled = () => simulation.bindings.enabled.get(id) ?? false;
            instance.addMesh(mesh);
          }
        }
        for (const component of pack.components) {
          if (
            component.dataType !== ComponentData.MeshRenderer ||
            !rendererCanPlay(pack, component.id, component.enabled)
          )
            continue;
          const node = simulation.scene.nodes.get(component.nodeId);
          if (!node) continue;
          const definition = component.data as R<MeshRendererT>;
          const filter = pack.getComponent(definition.meshFilterComponentId)!
            .data as R<MeshFilterT>;
          const geometry = filter.meshAssetId ? pack.getMesh(filter.meshAssetId) : undefined;
          for (const pass of sceneMaterialPasses(definition, geometry)) {
            const material =
              simulation.bindings.materials.get(`${component.id}:${pass.slot}`) ??
              pack.document.materials.find((m) => m.id === definition.materials[pass.slot])!;
            if (!resolveSourceMaterial(pack, material).drawColor) continue;
            const lease = this.acquireTexture(pack, material);
            releases.push(lease.release);
            const texture = await lease.promise;
            check(!this.disposed, 'DISPOSED', 'Runtime has been destroyed');
            const mesh = new SceneMesh(
              node,
              definition,
              material,
              geometry!,
              pass.submesh,
              texture,
              pack,
            );
            mesh.animationEnabled = () => simulation.bindings.enabled.get(component.id) ?? false;
            instance.addMesh(mesh);
          }
        }
        for (const component of pack.components) {
          if (
            component.dataType !== ComponentData.SpriteRenderer ||
            !rendererCanPlay(pack, component.id, component.enabled)
          )
            continue;
          const node = simulation.scene.nodes.get(component.nodeId);
          if (!node) continue;
          const definition = component.data as R<SpriteRendererT>;
          if (!definition.spriteAssetId) continue;
          const sprite = pack.document.assets.find(
            (a) => a.id === definition.spriteAssetId,
          )!.sprite!;
          const geometry = spriteGeometry(pack, sprite, definition);
          if (!geometry.indices.length) continue;
          for (const [slot, id] of definition.materials.entries()) {
            if (!id) continue;
            const original =
              simulation.bindings.materials.get(`${component.id}:${slot}`) ??
              pack.document.materials.find((m) => m.id === id)!;
            if (!resolveSourceMaterial(pack, original).drawColor) continue;
            const material = spriteMaterial(original, sprite);
            const lease = this.acquireTexture(pack, material, spriteTextureKey(sprite));
            releases.push(lease.release);
            const texture = await lease.promise;
            check(!this.disposed, 'DISPOSED', 'Runtime has been destroyed');
            const renderer = new MeshRendererDefinition(
              0,
              [id],
              definition.sortingLayerId,
              definition.sortingLayerIndex,
              definition.sortingOrder,
            );
            const mesh = new SceneMesh(node, renderer, material, geometry, 0, texture, pack);
            mesh.animationEnabled = () => simulation.bindings.enabled.get(component.id) ?? false;
            mesh.rendererColor = () =>
              simulation.bindings.spriteColors.get(component.id) ?? definition.color!;
            mesh.sortAtPivot = definition.sortPoint === 1;
            masks.attach(mesh, definition);
            instance.addMesh(mesh);
          }
        }
        const ui = await createUIRenderers(pack, simulation, async (material, key) => {
          const lease = this.acquireTexture(pack, material, key);
          releases.push(lease.release);
          const texture = await lease.promise;
          return texture;
        });
        for (const mesh of ui) {
          if (mesh.uiOverlay && camera && camera !== cameras[0]) mesh.destroy();
          else instance.addMesh(mesh);
        }
      }
      instance.beginCameraPass(undefined);
      check(!this.disposed, 'DISPOSED', 'Runtime has been destroyed');
      instance.initializeScripts();
      for (const issue of compatibility.issues)
        if (
          issue.severity === 'warning' &&
          !simulation.diagnostics.some(
            (diagnostic) =>
              diagnostic.code === issue.code && diagnostic.componentId === issue.componentId,
          )
        )
          simulation.diagnostics.push({
            code: issue.code,
            message: issue.message,
            ...(issue.componentId === undefined ? {} : { componentId: issue.componentId }),
          });
      this.instances.add(instance);
      return instance;
    } catch (error) {
      instance.destroy();
      if (this.textures.get(pack)?.size === 0) this.textures.delete(pack);
      throw error;
    }
  }
  private acquireTexture(
    pack: EffectPack,
    material: R<MaterialT>,
    cacheKey: number | string = material.id,
  ): { promise: Promise<Texture>; release: () => void } {
    const source = resolveSourceMaterial(pack, material);
    material = source.material;
    if (source.builtinTexture) cacheKey = 'builtin:10300';
    if (material.textures.length === 0 && !source.builtinTexture)
      return { promise: Promise.resolve(Texture.WHITE), release: () => {} };
    let cache = this.textures.get(pack);
    if (!cache) {
      cache = new Map();
      this.textures.set(pack, cache);
    }
    let lease = cache.get(cacheKey);
    if (!lease) {
      const binding = material.textures[0];
      const builtin = !!source.builtinTexture;
      const mipmaps = builtin ? defaultParticleMips() : undefined;
      check(binding || builtin, 'CAPABILITY', 'Material requires a texture');
      const bytes = mipmaps?.[0] ?? pack.getAssetBytes(binding!.imageId);
      check(bytes, 'SEMANTIC', 'Missing texture bytes');
      const size = builtin ? { width: 64, height: 64 } : pack.getImageSize(binding!.imageId);
      check(size, 'CAPABILITY', 'Unsupported source texture encoding');
      const { width, height } = size;
      const hdr = isOpenExr(bytes);
      const max = this.renderer.gl.getParameter(this.renderer.gl.MAX_TEXTURE_SIZE) as number;
      check(
        width <= max && height <= max && width * height <= 16_777_216,
        'LIMIT',
        'Decoded texture exceeds GPU/pixel limit',
      );
      check(
        builtin || hdr || typeof createImageBitmap === 'function',
        'HOST',
        'ImageBitmap decoding is required',
      );
      const s = binding?.sampler;

      const pixels = width * height;
      check(
        this.retainedPixels + pixels <= 64 * 1024 * 1024,
        'LIMIT',
        'Runtime decoded texture budget exceeded',
      );
      this.retainedPixels += pixels;
      const record: TextureLease = { refs: 0, pixels, promise: Promise.resolve(Texture.EMPTY) };
      record.promise = (async () => {
        const half = hdr ? decodeExrPixels(bytes) : undefined;
        const bitmap =
          half || builtin
            ? undefined
            : await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }), {
                premultiplyAlpha: 'none',
                colorSpaceConversion: 'none',
              });
        if (bitmap) record.bitmap = bitmap;
        const wrap = (mode: AddressMode | undefined) =>
          mode === AddressMode.Repeat
            ? 'repeat'
            : mode === AddressMode.Mirror
              ? 'mirror-repeat'
              : 'clamp-to-edge';
        const style = {
          alphaMode: 'no-premultiply-alpha',
          autoGenerateMipmaps: !builtin && s?.minFilter === FilterMode.Trilinear,
          mipmapFilter: s?.minFilter === FilterMode.Trilinear ? 'linear' : 'nearest',
          minFilter: s?.minFilter === FilterMode.Nearest ? 'nearest' : 'linear',
          magFilter: s?.magFilter === FilterMode.Nearest ? 'nearest' : 'linear',
          addressModeU: wrap(s?.wrapU),
          addressModeV: wrap(s?.wrapV),
        } as const;
        return new Texture({
          source: mipmaps
            ? new CompressedSource({
                ...style,
                resource: mipmaps,
                width,
                height,
                format: 'rgba8unorm',
              })
            : half
              ? new BufferImageSource({
                  ...style,
                  resource: half.rgba,
                  width,
                  height,
                  format: 'rgba16float',
                })
              : new ImageSource({ ...style, resource: bitmap!, format: 'rgba8unorm' }),
        });
      })();
      lease = record;
      cache.set(cacheKey, record);
    }
    lease.refs++;
    const record = lease,
      activeCache = cache;
    let released = false;
    return {
      promise: lease.promise,
      release: () => {
        if (released) return;
        released = true;
        if (--record.refs === 0) {
          this.retainedPixels -= record.pixels;
          activeCache.delete(cacheKey);
          if (activeCache.size === 0) this.textures.delete(pack);
          void record.promise.then(
            (texture) => {
              texture.destroy(true);
              record.bitmap?.close();
            },
            () => record.bitmap?.close(),
          );
        }
      },
    };
  }
  /** Destroys every live instance and clears registered scripts. */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    let failure: unknown;
    for (const instance of this.instances)
      try {
        instance.destroy();
      } catch (error) {
        failure ??= error;
      }
    this.scripts.clear();
    this.scriptDeclarations.clear();
    if (failure) throw failure;
  }
}
