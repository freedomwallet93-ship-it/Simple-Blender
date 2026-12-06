/* Ported from Mesh2Motion (MIT) — minimal shim of lib/RigConfig.ts.
 * The full file pulls in the asset manifest; solvers only need the
 * position-tracking bone name per skeleton type. */
import { SkeletonType } from './enums/SkeletonType'

interface RigConfigEntry {
  position_tracking_bone_name: string
}

const BY_TYPE: Partial<Record<SkeletonType, RigConfigEntry>> = {
  [SkeletonType.Human]: { position_tracking_bone_name: 'pelvis' },
  [SkeletonType.Fox]: { position_tracking_bone_name: 'hips' },
  [SkeletonType.Bird]: { position_tracking_bone_name: 'pelvis' },
  [SkeletonType.Dragon]: { position_tracking_bone_name: 'pelvis' },
  [SkeletonType.Kaiju]: { position_tracking_bone_name: 'pelvis' },
  [SkeletonType.Spider]: { position_tracking_bone_name: 'root' },
  [SkeletonType.Snake]: { position_tracking_bone_name: 'root' },
  [SkeletonType.Fish]: { position_tracking_bone_name: 'root' },
  [SkeletonType.Horse]: { position_tracking_bone_name: 'pelvis' },
}

export class RigConfig {
  static by_skeleton_type(skeleton_type: SkeletonType): RigConfigEntry | undefined {
    return BY_TYPE[skeleton_type]
  }
}
