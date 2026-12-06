import * as THREE from "three";

/** Shared camera state for split viewports: whichever side the user drags writes, the other follows. */
export class CameraSync {
  pos = new THREE.Vector3();
  target = new THREE.Vector3();
  seq = 0;
  owner = "";
}
