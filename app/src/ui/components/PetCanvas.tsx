import React from 'react';
import { Animated, Easing, Image } from 'react-native';

import { getPetPack } from '../../pet';
import { PetRuntime } from '../../pet/PetRuntime';
import { PET_SHEETS } from '../../pet/sheets';
import type { PetRole, PetState } from '../../pet/types';

type MotionPreset =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'fastWork'
  | 'attention'
  | 'error'
  | 'sleeping'
  | 'carrying'
  | 'roam'
  | 'celebrate'
  | 'waking'
  | 'tickle'
  | 'tapLeft'
  | 'tapRight'
  | 'drag';

function resolveMotionPreset(animation: string, petState?: PetState): MotionPreset | null {
  if (animation === 'react-tickle') return 'tickle';
  if (animation === 'react-left') return 'tapLeft';
  if (animation === 'react-right') return 'tapRight';
  if (animation === 'react-drag') return 'drag';
  if (!petState) return null;
  if (petState === 'notification') return 'celebrate';
  if (petState === 'waking') return 'waking';
  if (petState === 'carrying') return 'carrying';
  if (petState === 'roam') return 'roam';
  if (petState === 'sweeping' || petState === 'juggling') return 'fastWork';
  if (petState === 'working') return 'working';
  if (petState === 'thinking') return 'thinking';
  if (petState === 'attention') return 'attention';
  if (petState === 'error') return 'error';
  if (petState === 'sleeping') return 'sleeping';
  return 'idle';
}

function periodForPreset(preset: MotionPreset): number {
  switch (preset) {
    case 'error':
      return 240;
    case 'tickle':
      return 280;
    case 'tapLeft':
    case 'tapRight':
      return 420;
    case 'celebrate':
    case 'waking':
      return 500;
    case 'fastWork':
      return 560;
    case 'attention':
      return 700;
    case 'working':
    case 'carrying':
      return 820;
    case 'drag':
      return 900;
    case 'roam':
      return 1800;
    case 'sleeping':
      return 3400;
    default:
      return 2500;
  }
}

/**
 * 内置 sprite sheet 渲染器：按 pack 的 frames[].ms 逐帧裁剪，并叠加
 * 按「交互动作 + 状态」实时切换的程序化骨骼动画，确保单帧与多帧角色都灵动有神。
 */
export function PetCanvas({
  role,
  animation,
  size = 64,
  petState,
}: {
  role: PetRole;
  animation: string;
  size?: number;
  petState?: PetState;
}): React.ReactElement {
  const pack = getPetPack(role);
  const anim = pack.animations[animation] ?? pack.animations[pack.states.idle] ?? pack.animations.idle;
  const sheet = PET_SHEETS[role][animation] ?? PET_SHEETS[role].idle;
  const runtime = React.useRef<PetRuntime | null>(null);
  const [cell, setCell] = React.useState(0);
  const motionPhase = React.useRef(new Animated.Value(0)).current;
  const preset = resolveMotionPreset(animation, petState);

  React.useEffect(() => {
    if (!preset) {
      motionPhase.setValue(0);
      return;
    }
    motionPhase.setValue(0);
    const periodMs = periodForPreset(preset);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(motionPhase, {
          toValue: 1,
          duration: periodMs * 0.5,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(motionPhase, {
          toValue: 0,
          duration: periodMs * 0.5,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [preset, motionPhase]);

  React.useEffect(() => {
    if (!anim) return;
    if (!runtime.current) runtime.current = new PetRuntime();
    const rt = runtime.current;
    rt.reset();
    rt.play(anim, { restart: true });
    setCell(anim.frames[0]?.i ?? 0);

    if (anim.frames.length <= 1) return;

    let raf = 0;
    let last = Date.now();
    const tick = (now: number): void => {
      const frame = rt.advance(now - last);
      last = now;
      if (frame) setCell(frame.frame.i);
      if (!rt.isFinished) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anim, role]);

  const rigTransform = React.useMemo(() => {
    if (!preset) return [];
    switch (preset) {
      case 'tickle':
        return [
          { scale: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [1, 1.09] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['-8deg', '8deg'] }) },
        ];
      case 'tapLeft':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -5] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-8deg'] }) },
        ];
      case 'tapRight':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -5] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '8deg'] }) },
        ];
      case 'drag':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [-2, -6] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['-6deg', '6deg'] }) },
        ];
      case 'celebrate':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -8] }) },
          { scale: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] }) },
        ];
      case 'waking':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -5] }) },
          { scaleY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.07] }) },
        ];
      case 'carrying':
        return [
          { translateX: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [-3, 3] }) },
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) },
        ];
      case 'roam':
        return [
          { translateX: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [-6, 6] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['-2.5deg', '2.5deg'] }) },
        ];
      case 'thinking':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['-4deg', '4deg'] }) },
        ];
      case 'working':
      case 'fastWork':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -5.5] }) },
          { rotate: motionPhase.interpolate({ inputRange: [0, 1], outputRange: ['-3deg', '3deg'] }) },
        ];
      case 'attention':
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) },
          { scale: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] }) },
        ];
      case 'error':
        return [{ translateX: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [-4, 4] }) }];
      case 'sleeping':
        return [
          { scaleY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.03] }) },
          { rotate: '3deg' },
        ];
      default:
        return [
          { translateY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0, -2.5] }) },
          { scaleY: motionPhase.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1.015] }) },
        ];
    }
  }, [preset, motionPhase]);

  if (!anim) return <></>;

  const scale = size / anim.frameH;
  const cols = anim.cols;
  const rows = Math.max(1, Math.ceil(anim.frames.length / cols));
  const cellW = anim.frameW * scale;
  const cellH = anim.frameH * scale;
  const col = cell % cols;
  const row = Math.floor(cell / cols);

  return (
    <Animated.View style={{ width: size, height: size, overflow: 'hidden', transform: rigTransform }}>
      <Image
        source={sheet}
        resizeMode="stretch"
        fadeDuration={0}
        style={{
          position: 'absolute',
          width: cellW * cols,
          height: cellH * rows,
          left: -col * cellW,
          top: -row * cellH,
        }}
      />
    </Animated.View>
  );
}
