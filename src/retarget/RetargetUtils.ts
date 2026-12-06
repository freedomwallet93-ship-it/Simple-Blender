/* Ported from Mesh2Motion (MIT) — https://github.com/Mesh2Motion/mesh2motion-app
 * Slim extract of retarget/RetargetUtils.ts: only the methods the ported
 * retarget/composer modules call (the original file also carries UI helpers
 * that depend on ModalDialog and are not needed headlessly). */
import { Group, Matrix4, Quaternion, Skeleton, Vector3, type Bone, type Object3D, type SkinnedMesh } from 'three'
import type { BoneRestTransform } from './interfaces/BoneRestTransform'

export class RetargetUtils {
  /** Collect bones parents-first (Pose relies on this order). */
  static collect_bones(object: Object3D, bones: Bone[] = []): Bone[] {
    if (object.type === 'Bone') bones.push(object as Bone)
    object.children.forEach((child) => this.collect_bones(child, bones))
    return bones
  }

  /** Snapshot local transforms while the skeleton is known to be at rest. */
  static capture_bone_rest_transforms(skeleton: Skeleton): BoneRestTransform[] {
    return skeleton.bones.map((bone) => ({
      position: bone.position.clone(),
      quaternion: bone.quaternion.clone(),
      scale: bone.scale.clone(),
    }))
  }

  /** Recover rest pose from bind matrices (target may be mid-animation). */
  static capture_bind_pose_rest_transforms(skinned_mesh: SkinnedMesh): BoneRestTransform[] {
    const skeleton: Skeleton = skinned_mesh.skeleton
    skinned_mesh.updateWorldMatrix(true, false)

    // bindMatrixInverse can't be used here: in attached mode three.js overwrites it
    const bind_space_to_world = new Matrix4()
    if (skinned_mesh.bindMode === 'attached') {
      bind_space_to_world.copy(skinned_mesh.matrixWorld).multiply(skinned_mesh.bindMatrix.clone().invert())
    }

    const rest_world_matrices: Matrix4[] = skeleton.boneInverses.map((bone_inverse) =>
      bind_space_to_world.clone().multiply(bone_inverse.clone().invert()),
    )

    const parent_inverse = new Matrix4()
    const local = new Matrix4()

    return skeleton.bones.map((bone, index) => {
      const parent_index: number = bone.parent !== null ? skeleton.bones.indexOf(bone.parent as Bone) : -1
      if (parent_index !== -1) {
        parent_inverse.copy(rest_world_matrices[parent_index]).invert()
      } else if (bone.parent !== null) {
        bone.parent.updateWorldMatrix(true, false)
        parent_inverse.copy(bone.parent.matrixWorld).invert()
      } else {
        parent_inverse.identity()
      }

      local.copy(parent_inverse).multiply(rest_world_matrices[index])

      const rest_transform: BoneRestTransform = {
        position: new Vector3(),
        quaternion: new Quaternion(),
        scale: new Vector3(),
      }
      local.decompose(rest_transform.position, rest_transform.quaternion, rest_transform.scale)
      return rest_transform
    })
  }

  /** Invert a one-to-one mapping (first writer wins on collisions). */
  static reverse_bone_mapping_one_to_one(bone_mappings: Map<string, string>): Map<string, string> {
    const reverse_mapping = new Map<string, string>()
    bone_mappings.forEach((source_bone_name, target_bone_name) => {
      if (!reverse_mapping.has(source_bone_name)) {
        reverse_mapping.set(source_bone_name, target_bone_name)
      }
    })
    return reverse_mapping
  }

  /**
   * Detached clone of a skeleton (bones re-parented under standalone groups),
   * restoring the captured rest pose instead of Skeleton.pose() — pose() would
   * double-apply the armature transform on the detached root.
   */
  static clone_skeleton(source_skeleton: Skeleton, rest_transforms: BoneRestTransform[] = []): Skeleton {
    const original_to_clone = new Map<Bone, Bone>()
    const root_bones = source_skeleton.bones.filter((bone) => bone.parent === null || bone.parent.type !== 'Bone')
    const detached_parent_cache = new Map<Object3D, Object3D>()

    const ensure_detached_parent = (source_parent: Object3D): Object3D => {
      const cached_parent = detached_parent_cache.get(source_parent)
      if (cached_parent !== undefined) return cached_parent
      const detached_parent = new Group()
      source_parent.updateWorldMatrix(true, false)
      source_parent.matrixWorld.decompose(detached_parent.position, detached_parent.quaternion, detached_parent.scale)
      detached_parent.updateMatrixWorld(true)
      detached_parent_cache.set(source_parent, detached_parent)
      return detached_parent
    }

    root_bones.forEach((root_bone) => {
      const cloned_root = root_bone.clone(true)
      if (root_bone.parent !== null && root_bone.parent.type !== 'Bone') {
        ensure_detached_parent(root_bone.parent).add(cloned_root)
      }
      const stack: Array<{ original: Bone; cloned: Bone }> = [{ original: root_bone, cloned: cloned_root }]
      while (stack.length > 0) {
        const pair = stack.pop()
        if (pair === undefined) continue
        original_to_clone.set(pair.original, pair.cloned)
        const original_children = pair.original.children.filter((child) => child.type === 'Bone') as Bone[]
        const cloned_children = pair.cloned.children.filter((child) => child.type === 'Bone') as Bone[]
        for (let i = 0; i < original_children.length; i++) {
          stack.push({ original: original_children[i], cloned: cloned_children[i] })
        }
      }
    })

    const cloned_bones = source_skeleton.bones
      .map((bone) => original_to_clone.get(bone))
      .filter((bone): bone is Bone => bone !== undefined)
    const cloned_bone_inverses = source_skeleton.boneInverses.map((inverse) => inverse.clone())
    const cloned_skeleton = new Skeleton(cloned_bones, cloned_bone_inverses)

    if (rest_transforms.length === cloned_bones.length) {
      cloned_bones.forEach((bone, index) => {
        bone.position.copy(rest_transforms[index].position)
        bone.quaternion.copy(rest_transforms[index].quaternion)
        bone.scale.copy(rest_transforms[index].scale)
      })
    }
    cloned_bones.forEach((bone) => {
      if (bone.parent?.type !== 'Bone') bone.updateMatrixWorld(true)
    })
    return cloned_skeleton
  }
}
