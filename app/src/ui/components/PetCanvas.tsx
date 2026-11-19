import React from 'react';
import { Animated, Easing, Image, View } from 'react-native';

import { getPetPack } from '../../pet';
import { PetRuntime } from '../../pet/PetRuntime';
import { PET_SHEETS } from '../../pet/sheets';
import type { PetRole, PetState } from '../../pet/types';

/**
 * 内置 sprite sheet 渲染器：按 pack 的 frames[].ms 逐帧裁剪，并叠加
 * 轻量的原生动画驱动姿态律动（呼吸/思考歪头/干活跳跃/睡觉深呼吸），
 * 让单帧角色（如小寄）同样具备生命感。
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

  React.useEffect(() => {
    if (!petState) {
      motionPhase.setValue(0);
      return;
    }
    motionPhase.setValue(0);
    const periodMs =
      petState === 'working' || petState === 'juggling' || petState === 'sweeping'
        ? 900
        : petState === 'attention' || petState === 'error'
          ? 700
          : petState === 'sleeping'
            ? 3400
            : 2600;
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
  }, [petState, motionPhase]);

  React.useEffect(() => {
    if (!anim) return;
    if (!runtime.current) runtime.current = new PetRuntime();
    const rt = runtime.current;
    rt.reset();
    rt.play(anim, { restart: true });
    setCell(anim.frames[0]?.i ?? 0);

    // 单帧状态图（如小寄）：不需要逐帧时钟，省掉常驻 RAF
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
    if (!petState) return [];
    if (petState === 'thinking') {
      return [
        {
          translateY: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: [0, -2.5],
          }),
        },
        {
          rotate: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: ['-3.5deg', '3.5deg'],
          }),
        },
      ];
    }
    if (petState === 'working' || petState === 'juggling' || petState === 'sweeping') {
      return [
        {
          translateY: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: [0, -5],
          }),
        },
        {
          rotate: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: ['-2.5deg', '2.5deg'],
          }),
        },
      ];
    }
    if (petState === 'attention') {
      return [
        {
          scale: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: [1, 1.07],
          }),
        },
      ];
    }
    if (petState === 'error') {
      return [
        {
          translateX: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: [-2.5, 2.5],
          }),
        },
      ];
    }
    if (petState === 'sleeping') {
      return [
        {
          scaleY: motionPhase.interpolate({
            inputRange: [0, 1],
            outputRange: [0.95, 1.03],
          }),
        },
        { rotate: '2deg' },
      ];
    }
    return [
      {
        translateY: motionPhase.interpolate({
          inputRange: [0, 1],
          outputRange: [0, -2],
        }),
      },
      {
        scaleY: motionPhase.interpolate({
          inputRange: [0, 1],
          outputRange: [0.98, 1.02],
        }),
      },
    ];
  }, [petState, motionPhase]);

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
