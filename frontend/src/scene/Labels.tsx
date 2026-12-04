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

/** Inside the Canvas: projects each label anchor to screen space every frame and moves its DOM node. */
export function LabelProjector({ labels, refs }: { labels: SceneLabel[]; refs: Refs }) {
  const { camera, size } = useThree();
  const v = useRef(new THREE.Vector3());
  useFrame(() => {
    for (const l of labels) {
      const el = refs.current.get(l.id);
      if (!el) continue;
      v.current.set(...l.pos).project(camera);
      const behind = v.current.z > 1;
      const x = (v.current.x * 0.5 + 0.5) * size.width;
      const y = (-v.current.y * 0.5 + 0.5) * size.height;
      el.style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
      el.style.visibility = behind ? "hidden" : "visible";
    }
  });
  return null;
}

/** Outside the Canvas: absolutely positioned label nodes over the scene. */
export function LabelOverlay({ labels, refs }: { labels: SceneLabel[]; refs: Refs }) {
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }} aria-hidden={false}>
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
