/* Ported from Mesh2Motion (MIT) — https://github.com/Mesh2Motion/mesh2motion-app */
import { type Quaternion } from 'three'

export interface BoneRestRotation {
  name: string
  rest_quaternion: Quaternion
}
