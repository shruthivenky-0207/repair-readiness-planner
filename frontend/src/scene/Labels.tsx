import { useFrame, useThree } from "@react-three/fiber";
import { useRef, type MutableRefObject, type ReactNode } from "react";
import * as THREE from "three";

export interface SceneLabel {
  id: string;
  pos: [number, number, number];
  content: ReactNode;
  className?: string;
  testId?: string;
}

type Refs = MutableRefObject<Map<string, HTMLDivElement>>;
interface Box { l: number; t: number; r: number; b: number }

const GAP = 3;
const overlaps = (a: Box, b: Box) => a.l < b.r + GAP && b.l < a.r + GAP && a.t < b.b + GAP && b.t < a.b + GAP;

/**
 * Inside the Canvas: projects each label anchor to screen space every frame and moves its DOM node.
 * Labels are placed in array order. A label that would overlap one already placed is lifted above it,
 * so facility names (listed first) stay put and shipment tags move out of their way.
 */
export function LabelProjector({ labels, refs }: { labels: SceneLabel[]; refs: Refs }) {
  const { camera, size } = useThree();
  const v = useRef(new THREE.Vector3());
  useFrame(() => {
    // read every size first, then write, to avoid layout thrash
    const items = labels
      .map((l) => ({ l, el: refs.current.get(l.id) }))
      .filter((x): x is { l: SceneLabel; el: HTMLDivElement } => !!x.el)
      .map(({ l, el }) => ({ l, el, w: el.offsetWidth, h: el.offsetHeight }));
    const placed: Box[] = [];
    for (const { l, el, w, h } of items) {
      v.current.set(...l.pos).project(camera);
      if (v.current.z > 1) {
        el.style.visibility = "hidden";
        continue;
      }
      const x = (v.current.x * 0.5 + 0.5) * size.width;
      const y = (-v.current.y * 0.5 + 0.5) * size.height;
      const box: Box = { l: x - w / 2, t: y - h, r: x + w / 2, b: y };
      for (let i = 0; i < 10; i++) {
        const hit = placed.find((p) => overlaps(box, p));
        if (!hit) break;
        const lift = box.b - hit.t + GAP;
        box.t -= lift;
        box.b -= lift;
      }
      placed.push(box);
      el.style.transform = `translate(${Math.round(box.l)}px, ${Math.round(box.t)}px)`;
      el.style.visibility = "visible";
    }
  });
  return null;
}

/** Outside the Canvas: absolutely positioned label nodes over the scene. */
export function LabelOverlay({ labels, refs }: { labels: SceneLabel[]; refs: Refs }) {
  return (
    <div className="label-layer">
      {labels.map((l) => (
        <div
          key={l.id}
          ref={(el) => {
            if (el) refs.current.set(l.id, el);
            else refs.current.delete(l.id);
          }}
          className={`scene-label ${l.className ?? ""}`}
          data-testid={l.testId}
          style={{ position: "absolute", left: 0, top: 0, visibility: "hidden" }}
        >
          {l.content}
        </div>
      ))}
    </div>
  );
}
