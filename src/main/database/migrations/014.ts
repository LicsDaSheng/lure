// NULL 分别表示网关未声明图片输入能力、用户未覆盖自动判断。
export const modelVision = `
ALTER TABLE provider_models ADD COLUMN reported_vision INTEGER CHECK(reported_vision IN (0,1));
ALTER TABLE provider_models ADD COLUMN vision_override INTEGER CHECK(vision_override IN (0,1));
`;
