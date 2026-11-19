/**
 * 真 dsh 事件流 → Turn/Block 投影共享实现已迁移至 `app/src/lib/dshProject.ts`，
 * 以便桌面端真引擎桥与手机端免脚本直连传输层共用且可被 Metro 打包。
 */
export * from '../../../app/src/lib/dshProject';
