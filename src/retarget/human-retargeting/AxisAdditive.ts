/* Ported from Mesh2Motion (MIT) — https://github.com/Mesh2Motion/mesh2motion-app */
import Transform from './Transform'
import Vec3 from './Vec3'
import Quat from './Quat'
import type { Retargeter } from './Retargeter'

// Apply rotation to the first join in the chain
// by using one of the inverse direction as the
// rotational axis
export class AxisAdditive {
  chainName: string
  onAxis: string
  angle: number

  constructor(chName: string, axis = 'y', rad = 0) {
    this.chainName = chName
    this.onAxis = axis
    this.angle = rad
  }

  apply(rt: Retargeter) {
    if (this.angle === 0) return

    const ch = rt.tarRig.chains[this.chainName]
    const itm = ch[0]
    const ptran = rt.pose.getWorld(itm.pidx)
    const ctran = new Transform().fromMul(ptran, rt.pose.joints[itm.idx].local)

    const axis = new Vec3()
    switch (this.onAxis) {
      case 'y':
        axis.fromQuat(ctran.rot, itm.twist)
        break
      default:
        console.log('ERROR : AxisAdditive - Axis not implemented', this.onAxis)
        return
    }

    const q = new Quat()
      .fromAxisAngle(axis, this.angle)
      .mul(ctran.rot)
      .pmulInvert(ptran.rot)

    rt.pose.setRot(itm.idx, q)
  }
}
