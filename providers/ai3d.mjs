/**
 * AI Image-to-3D Provider Abstraction Layer
 * Supports Meshy AI & Tripo AI with server-side env credentials,
 * plus a clearly labeled development mock workflow when keys are absent.
 */

export function createMinimalGarmentGLB() {
  // Valid binary glTF 2.0 (.glb) containing a single triangle/quad placeholder mesh
  // Used only in mock-dev mode when MESHY_API_KEY / TRIPO_API_KEY are not configured.
  const json = JSON.stringify({
    asset: { version: "2.0", generator: "INVISIBLE-HAND-DEV-MOCK" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "GarmentPlaceholder" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 }],
    accessors: [{
      bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
      max: [0.5, 0.7, 0], min: [-0.5, -0.7, 0]
    }]
  });
  const jsonPad = json + " ".repeat((4 - (json.length % 4)) % 4);
  const jsonBuf = Buffer.from(jsonPad, "utf8");
  const binBuf = Buffer.alloc(36);
  const verts = new Float32Array([0, 0.7, 0, -0.5, -0.7, 0, 0.5, -0.7, 0]);
  Buffer.from(verts.buffer).copy(binBuf);

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546C67, 0); // "glTF"
  out.writeUInt32LE(2, 4);          // version 2
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4E4F534A, 16); // "JSON"
  jsonBuf.copy(out, 20);
  const binOff = 20 + jsonBuf.length;
  out.writeUInt32LE(binBuf.length, binOff);
  out.writeUInt32LE(0x004E4942, binOff + 4); // "BIN\0"
  binBuf.copy(out, binOff + 8);
  return out;
}

export class AI3DProviderManager {
  constructor() {
    this.meshyKey = process.env.MESHY_API_KEY || "";
    this.tripoKey = process.env.TRIPO_API_KEY || "";
  }

  getProviderStatus() {
    return {
      meshy: { configured: Boolean(this.meshyKey), mode: this.meshyKey ? "live" : "mock-dev" },
      tripo: { configured: Boolean(this.tripoKey), mode: this.tripoKey ? "live" : "mock-dev" }
    };
  }

  async submitTask({ provider, frontImageUrl, prompt }) {
    if (provider === "meshy" && this.meshyKey) {
      const res = await fetch("https://api.meshy.ai/openapi/v1/image-to-3d", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${this.meshyKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ image_url: frontImageUrl, enable_pbr: true })
      });
      if (!res.ok) throw new Error(`Meshy API error: ${res.status}`);
      const data = await res.json();
      return { providerTaskId: data.result, mode: "live" };
    }

    if (provider === "tripo" && this.tripoKey) {
      const res = await fetch("https://api.tripo3d.ai/v2/openapi/task", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${this.tripoKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ type: "image_to_model", file: { type: "url", url: frontImageUrl } })
      });
      if (!res.ok) throw new Error(`Tripo API error: ${res.status}`);
      const data = await res.json();
      return { providerTaskId: data.data?.task_id, mode: "live" };
    }

    // Clearly labeled mock-dev fallback when external keys are unavailable
    return {
      providerTaskId: `mock_${provider}_${Date.now()}`,
      mode: "mock-dev"
    };
  }
}
