// Aion Instruct (Microsoft), `aion_instruct`: a dense decoder with Qwen3's
// block — RMS-normed query and key heads, SwiGLU, tied embeddings — over an
// irregular per-layer list of sliding-window and full-attention layers, each
// type with its own RoPE (YaRN on the full layers, plain on the sliding ones).
// mlx-swift-lm does not carry it; this follows mlx-lm's
// (mlx_lm/models/aion_instruct, ml-explore/mlx-lm #2091).

import Foundation
import MLX
import MLXLLM
import MLXLMCommon
import MLXNN

struct AionConfiguration: Decodable, Sendable {
    let hiddenSize: Int
    let layerCount: Int
    let intermediateSize: Int
    let headCount: Int
    let kvHeadCount: Int
    let headDim: Int
    let normEpsilon: Float
    let vocabularySize: Int
    let slidingWindow: Int
    let layerTypes: [String]
    /// The RoPE of each layer type, as the config writes it.
    let ropeParameters: [String: [String: StringOrNumber]]
    let maxPositionEmbeddings: Int?
    let attentionBias: Bool
    let tiedEmbeddings: Bool

    enum CodingKeys: String, CodingKey {
        case hiddenSize = "hidden_size"
        case layerCount = "num_hidden_layers"
        case intermediateSize = "intermediate_size"
        case headCount = "num_attention_heads"
        case kvHeadCount = "num_key_value_heads"
        case headDim = "head_dim"
        case normEpsilon = "rms_norm_eps"
        case vocabularySize = "vocab_size"
        case slidingWindow = "sliding_window"
        case layerTypes = "layer_types"
        case ropeParameters = "rope_parameters"
        case maxPositionEmbeddings = "max_position_embeddings"
        case attentionBias = "attention_bias"
        case tiedEmbeddings = "tie_word_embeddings"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hiddenSize = try c.decode(Int.self, forKey: .hiddenSize)
        layerCount = try c.decode(Int.self, forKey: .layerCount)
        intermediateSize = try c.decode(Int.self, forKey: .intermediateSize)
        headCount = try c.decode(Int.self, forKey: .headCount)
        kvHeadCount = try c.decodeIfPresent(Int.self, forKey: .kvHeadCount) ?? headCount
        headDim = try c.decodeIfPresent(Int.self, forKey: .headDim) ?? hiddenSize / headCount
        normEpsilon = try c.decodeIfPresent(Float.self, forKey: .normEpsilon) ?? 1e-6
        vocabularySize = try c.decode(Int.self, forKey: .vocabularySize)
        slidingWindow = try c.decode(Int.self, forKey: .slidingWindow)
        layerTypes = try c.decode([String].self, forKey: .layerTypes)
        ropeParameters = try c.decode([String: [String: StringOrNumber]].self, forKey: .ropeParameters)
        maxPositionEmbeddings = try c.decodeIfPresent(Int.self, forKey: .maxPositionEmbeddings)
        attentionBias = try c.decodeIfPresent(Bool.self, forKey: .attentionBias) ?? false
        tiedEmbeddings = try c.decodeIfPresent(Bool.self, forKey: .tiedEmbeddings) ?? true
        guard layerTypes.count == layerCount, headCount > 0, kvHeadCount > 0,
            headCount % kvHeadCount == 0, slidingWindow > 0,
            layerTypes.allSatisfy({
                ($0 == "full_attention" || $0 == "sliding_attention") && ropeParameters[$0] != nil
            })
        else {
            throw DecodingError.dataCorrupted(
                .init(codingPath: decoder.codingPath, debugDescription: "Invalid aion_instruct configuration"))
        }
    }
}

private final class AionAttention: Module {
    let headCount: Int
    let kvHeadCount: Int
    let headDim: Int
    let scale: Float
    let rope: RoPELayer
    @ModuleInfo(key: "q_proj") var qProj: Linear
    @ModuleInfo(key: "k_proj") var kProj: Linear
    @ModuleInfo(key: "v_proj") var vProj: Linear
    @ModuleInfo(key: "o_proj") var oProj: Linear
    @ModuleInfo(key: "q_norm") var qNorm: RMSNorm
    @ModuleInfo(key: "k_norm") var kNorm: RMSNorm

    init(_ c: AionConfiguration, layer: Int) {
        headCount = c.headCount
        kvHeadCount = c.kvHeadCount
        headDim = c.headDim
        scale = pow(Float(c.headDim), -0.5)
        let bias = c.attentionBias
        _qProj.wrappedValue = Linear(c.hiddenSize, c.headCount * c.headDim, bias: bias)
        _kProj.wrappedValue = Linear(c.hiddenSize, c.kvHeadCount * c.headDim, bias: bias)
        _vProj.wrappedValue = Linear(c.hiddenSize, c.kvHeadCount * c.headDim, bias: bias)
        _oProj.wrappedValue = Linear(c.headCount * c.headDim, c.hiddenSize, bias: bias)
        // The norm is applied to each head, not to the whole projection.
        _qNorm.wrappedValue = RMSNorm(dimensions: c.headDim, eps: c.normEpsilon)
        _kNorm.wrappedValue = RMSNorm(dimensions: c.headDim, eps: c.normEpsilon)
        let params = c.ropeParameters[c.layerTypes[layer]] ?? [:]
        rope = initializeRope(
            dims: c.headDim, base: params["rope_theta"]?.asFloat() ?? 10000, traditional: false,
            scalingConfig: params, maxPositionEmbeddings: c.maxPositionEmbeddings)
    }

    func callAsFunction(
        _ x: MLXArray, mask: MLXFast.ScaledDotProductAttentionMaskMode, cache: KVCache?
    ) -> MLXArray {
        let (b, l) = (x.dim(0), x.dim(1))
        var q = qNorm(qProj(x).reshaped(b, l, headCount, headDim)).transposed(0, 2, 1, 3)
        var k = kNorm(kProj(x).reshaped(b, l, kvHeadCount, headDim)).transposed(0, 2, 1, 3)
        var v = vProj(x).reshaped(b, l, kvHeadCount, headDim).transposed(0, 2, 1, 3)
        q = applyRotaryPosition(rope, to: q, offset: cache?.ropeOffset)
        k = applyRotaryPosition(rope, to: k, offset: cache?.ropeOffset)
        if let cache {
            (k, v) = cache.update(keys: k, values: v)
        }
        let out = MLXFast.scaledDotProductAttention(
            queries: q, keys: k, values: v, scale: scale, mask: mask)
        return oProj(out.transposed(0, 2, 1, 3).reshaped(b, l, -1))
    }
}

private final class AionMLP: Module {
    @ModuleInfo(key: "gate_proj") var gateProj: Linear
    @ModuleInfo(key: "up_proj") var upProj: Linear
    @ModuleInfo(key: "down_proj") var downProj: Linear

    init(_ c: AionConfiguration) {
        _gateProj.wrappedValue = Linear(c.hiddenSize, c.intermediateSize, bias: false)
        _upProj.wrappedValue = Linear(c.hiddenSize, c.intermediateSize, bias: false)
        _downProj.wrappedValue = Linear(c.intermediateSize, c.hiddenSize, bias: false)
    }

    func callAsFunction(_ x: MLXArray) -> MLXArray { downProj(silu(gateProj(x)) * upProj(x)) }
}

private final class AionLayer: Module {
    let sliding: Bool
    @ModuleInfo(key: "self_attn") var attention: AionAttention
    @ModuleInfo(key: "mlp") var mlp: AionMLP
    @ModuleInfo(key: "input_layernorm") var inputNorm: RMSNorm
    @ModuleInfo(key: "post_attention_layernorm") var postNorm: RMSNorm

    init(_ c: AionConfiguration, layer: Int) {
        sliding = c.layerTypes[layer] == "sliding_attention"
        _attention.wrappedValue = AionAttention(c, layer: layer)
        _mlp.wrappedValue = AionMLP(c)
        _inputNorm.wrappedValue = RMSNorm(dimensions: c.hiddenSize, eps: c.normEpsilon)
        _postNorm.wrappedValue = RMSNorm(dimensions: c.hiddenSize, eps: c.normEpsilon)
    }

    func callAsFunction(
        _ x: MLXArray, mask: MLXFast.ScaledDotProductAttentionMaskMode, cache: KVCache?
    ) -> MLXArray {
        let h = x + attention(inputNorm(x), mask: mask, cache: cache)
        return h + mlp(postNorm(h))
    }
}

private final class AionInner: Module {
    let config: AionConfiguration
    @ModuleInfo(key: "embed_tokens") var embedTokens: Embedding
    @ModuleInfo var layers: [AionLayer]
    @ModuleInfo var norm: RMSNorm

    init(_ c: AionConfiguration) {
        config = c
        _embedTokens.wrappedValue = Embedding(embeddingCount: c.vocabularySize, dimensions: c.hiddenSize)
        layers = (0 ..< c.layerCount).map { AionLayer(c, layer: $0) }
        norm = RMSNorm(dimensions: c.hiddenSize, eps: c.normEpsilon)
    }

    func callAsFunction(_ tokens: MLXArray, cache: [KVCache]?) -> MLXArray {
        var h = embedTokens(tokens)
        let n = h.dim(1)
        let full = config.layerTypes.firstIndex(of: "full_attention")
        let swa = config.layerTypes.firstIndex(of: "sliding_attention")
        let fullMask = full.map { makeAttentionMask(n: n, cache: cache?[$0], windowSize: nil) }
        let swaMask = swa.map {
            makeAttentionMask(n: n, cache: cache?[$0], windowSize: config.slidingWindow)
        }
        for (i, layer) in layers.enumerated() {
            let mask = (layer.sliding ? swaMask : fullMask) ?? .none
            h = layer(h, mask: mask, cache: cache?[i])
        }
        return norm(h)
    }
}

final class AionModel: Module, LLMModel {
    let config: AionConfiguration
    @ModuleInfo(key: "model") private var model: AionInner
    @ModuleInfo(key: "lm_head") private var lmHead: Linear?
    var vocabularySize: Int { config.vocabularySize }
    var loraLayers: [Module] { model.layers }

    init(_ c: AionConfiguration) {
        config = c
        _model.wrappedValue = AionInner(c)
        if !c.tiedEmbeddings {
            _lmHead.wrappedValue = Linear(c.hiddenSize, c.vocabularySize, bias: false)
        }
    }

    func callAsFunction(_ inputs: MLXArray, cache: [KVCache]?) -> MLXArray {
        let h = model(inputs, cache: cache)
        return lmHead.map { $0(h) } ?? model.embedTokens.asLinear(h)
    }

    func prepareCheckpoint(_ checkpoint: ModelCheckpoint) throws -> ModelCheckpoint {
        var checkpoint = checkpoint
        var weights = checkpoint.weights
        for key in Array(weights.keys) where key.contains("rotary_emb.inv_freq") {
            weights[key] = nil
        }
        if config.tiedEmbeddings {
            for key in Array(weights.keys) where key.hasPrefix("lm_head.") { weights[key] = nil }
        }
        checkpoint.weights = weights
        return checkpoint
    }

    func newCache(parameters: GenerateParameters? = nil) throws -> [KVCache] {
        try config.layerTypes.map {
            try makeHybridAttentionKVCache(
                parameters: parameters, slidingWindow: config.slidingWindow,
                usesSlidingWindow: $0 == "sliding_attention")
        }
    }
}

/// Teach the sidecar's factory about Aion Instruct. Idempotent.
public enum AionRegistration {
    public static func register() async {
        await LLMTypeRegistry.shared.registerModelType(
            "aion_instruct",
            creator: { data in
                AionModel(try JSONDecoder().decode(AionConfiguration.self, from: data))
            })
    }
}
