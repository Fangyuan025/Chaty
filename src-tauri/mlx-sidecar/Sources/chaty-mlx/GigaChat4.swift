// GigaChat 4 (Sber), `gigachat4`: Gated DeltaNet layers interleaved 3:1 with
// multi-head latent attention layers, whose keys DeepSeek Sparse Attention's
// lightning indexer narrows to `index_topk` once the context is longer; a
// GatedNorm before and after every block; 192 sigmoid-routed experts beside a
// shared one, their SwiGLU clamped; a softcapped head. mlx-swift-lm does not
// carry it; this follows the mlx-lm module published with
// Xylolabs/GigaChat4-37B-A4B-MLX-4bit (gigachat4.py, built on mlx-lm's
// qwen3_next and deepseek_v32). The MTP layer is not loaded.
//
// Checkpoints come in two layouts: converted for that module (experts
// stacked, kv_b_proj split into embed_q/unembed_out) and as converted from the
// HF weights directly (experts one by one, kv_b_proj whole, the MTP layer
// kept); `prepareCheckpoint` brings the second to the first.

import Foundation
import MLX
import MLXLLM
import MLXLMCommon
import MLXNN

struct GigaChat4Configuration: Decodable, Sendable {
    let vocabularySize: Int
    let hiddenSize: Int
    let intermediateSize: Int
    let moeIntermediateSize: Int
    let layerCount: Int
    let headCount: Int
    let sharedExpertCount: Int
    let expertCount: Int
    let expertsPerToken: Int
    let routedScalingFactor: Float
    let normTopKProb: Bool
    let firstDenseLayers: Int
    let kvLoraRank: Int
    let qLoraRank: Int
    let qkRopeHeadDim: Int
    let qkNopeHeadDim: Int
    let vHeadDim: Int
    let normEpsilon: Float
    let ropeTheta: Float
    let ropeScaling: [String: StringOrNumber]?
    let maxPositionEmbeddings: Int
    let ropeInterleave: Bool
    let attentionBias: Bool
    let gatingWeight: Float
    let gatedAttention: Bool
    let mlaScaling: Bool
    let fullAttentionLayers: [Int]
    let denseAttentionLayers: [Int]
    let linearKeyHeadDim: Int
    let linearValueHeadDim: Int
    let linearConvKernel: Int
    let linearKeyHeads: Int
    let linearValueHeads: Int
    let linearGateScale: Float
    let linearOutNormEpsilon: Float
    let swigluLimit: Float
    let logitSoftcap: Float
    let indexHeads: Int
    let indexHeadDim: Int
    let indexTopK: Int

    enum CodingKeys: String, CodingKey {
        case vocabularySize = "vocab_size"
        case hiddenSize = "hidden_size"
        case intermediateSize = "intermediate_size"
        case moeIntermediateSize = "moe_intermediate_size"
        case layerCount = "num_hidden_layers"
        case headCount = "num_attention_heads"
        case sharedExpertCount = "n_shared_experts"
        case expertCount = "n_routed_experts"
        case expertsPerToken = "num_experts_per_tok"
        case routedScalingFactor = "routed_scaling_factor"
        case normTopKProb = "norm_topk_prob"
        case nGroup = "n_group"
        case topKGroup = "topk_group"
        case firstDenseLayers = "first_k_dense_replace"
        case kvLoraRank = "kv_lora_rank"
        case qLoraRank = "q_lora_rank"
        case qkRopeHeadDim = "qk_rope_head_dim"
        case qkNopeHeadDim = "qk_nope_head_dim"
        case vHeadDim = "v_head_dim"
        case normEpsilon = "rms_norm_eps"
        case ropeTheta = "rope_theta"
        case ropeScaling = "rope_scaling"
        case maxPositionEmbeddings = "max_position_embeddings"
        case ropeInterleave = "rope_interleave"
        case attentionBias = "attention_bias"
        case normType = "norm_type"
        case layernormType = "layernorm_type"
        case gatingWeight = "layernorm_gating_weight"
        case gatedAttention = "gated_attention"
        case mlaScaling = "use_mla_scaling_factor"
        case sharedExpertSigmoid = "use_shared_expert_sigmoid"
        case fullAttentionLayers = "full_attention_layers"
        case denseAttentionLayers = "dense_attention_layers"
        case linearAttentionType = "linear_attention_type"
        case linearKeyHeadDim = "linear_key_head_dim"
        case linearValueHeadDim = "linear_value_head_dim"
        case linearConvKernel = "linear_conv_kernel_dim"
        case linearKeyHeads = "linear_num_key_heads"
        case linearValueHeads = "linear_num_value_heads"
        case linearGatingType = "linear_gating_type"
        case linearGateScale = "linear_sigmoid_gate_scale"
        case linearOutNormEpsilon = "linear_attn_o_norm_eps"
        case swigluLimit = "swiglu_limit"
        case logitSoftcap = "final_logit_softcapping"
        case indexHeads = "index_n_heads"
        case indexHeadDim = "index_head_dim"
        case indexTopK = "index_topk"
        case tiedEmbeddings = "tie_word_embeddings"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func bad(_ what: String) -> DecodingError {
            .dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "gigachat4: \(what)"))
        }
        vocabularySize = try c.decode(Int.self, forKey: .vocabularySize)
        hiddenSize = try c.decode(Int.self, forKey: .hiddenSize)
        intermediateSize = try c.decode(Int.self, forKey: .intermediateSize)
        moeIntermediateSize = try c.decode(Int.self, forKey: .moeIntermediateSize)
        layerCount = try c.decode(Int.self, forKey: .layerCount)
        headCount = try c.decode(Int.self, forKey: .headCount)
        sharedExpertCount = try c.decodeIfPresent(Int.self, forKey: .sharedExpertCount) ?? 1
        expertCount = try c.decode(Int.self, forKey: .expertCount)
        expertsPerToken = try c.decode(Int.self, forKey: .expertsPerToken)
        routedScalingFactor = try c.decodeIfPresent(Float.self, forKey: .routedScalingFactor) ?? 1
        normTopKProb = try c.decodeIfPresent(Bool.self, forKey: .normTopKProb) ?? true
        firstDenseLayers = try c.decodeIfPresent(Int.self, forKey: .firstDenseLayers) ?? 1
        kvLoraRank = try c.decode(Int.self, forKey: .kvLoraRank)
        qLoraRank = try c.decode(Int.self, forKey: .qLoraRank)
        qkRopeHeadDim = try c.decode(Int.self, forKey: .qkRopeHeadDim)
        qkNopeHeadDim = try c.decode(Int.self, forKey: .qkNopeHeadDim)
        vHeadDim = try c.decode(Int.self, forKey: .vHeadDim)
        normEpsilon = try c.decodeIfPresent(Float.self, forKey: .normEpsilon) ?? 1e-6
        ropeTheta = try c.decodeIfPresent(Float.self, forKey: .ropeTheta) ?? 100000
        ropeScaling = try c.decodeIfPresent([String: StringOrNumber].self, forKey: .ropeScaling)
        maxPositionEmbeddings = try c.decodeIfPresent(Int.self, forKey: .maxPositionEmbeddings) ?? 1_048_576
        ropeInterleave = try c.decodeIfPresent(Bool.self, forKey: .ropeInterleave) ?? true
        attentionBias = try c.decodeIfPresent(Bool.self, forKey: .attentionBias) ?? false
        gatingWeight = try c.decodeIfPresent(Float.self, forKey: .gatingWeight) ?? 2
        gatedAttention = try c.decodeIfPresent(Bool.self, forKey: .gatedAttention) ?? true
        mlaScaling = try c.decodeIfPresent(Bool.self, forKey: .mlaScaling) ?? true
        fullAttentionLayers = try c.decode([Int].self, forKey: .fullAttentionLayers)
        denseAttentionLayers = try c.decodeIfPresent([Int].self, forKey: .denseAttentionLayers) ?? []
        linearKeyHeadDim = try c.decode(Int.self, forKey: .linearKeyHeadDim)
        linearValueHeadDim = try c.decode(Int.self, forKey: .linearValueHeadDim)
        linearConvKernel = try c.decodeIfPresent(Int.self, forKey: .linearConvKernel) ?? 4
        linearKeyHeads = try c.decode(Int.self, forKey: .linearKeyHeads)
        linearValueHeads = try c.decode(Int.self, forKey: .linearValueHeads)
        linearGateScale = try c.decodeIfPresent(Float.self, forKey: .linearGateScale) ?? 1
        linearOutNormEpsilon =
            try c.decodeIfPresent(Float.self, forKey: .linearOutNormEpsilon) ?? normEpsilon
        swigluLimit = try c.decodeIfPresent(Float.self, forKey: .swigluLimit) ?? 0
        logitSoftcap = try c.decodeIfPresent(Float.self, forKey: .logitSoftcap) ?? 0
        indexHeads = try c.decodeIfPresent(Int.self, forKey: .indexHeads) ?? 0
        indexHeadDim = try c.decodeIfPresent(Int.self, forKey: .indexHeadDim) ?? 0
        indexTopK = try c.decodeIfPresent(Int.self, forKey: .indexTopK) ?? 0
        // What the module is written for; anything else is another model.
        let fixed: [(CodingKeys, String)] = [
            (.normType, "GatedNorm"), (.layernormType, "pre_post"),
            (.linearAttentionType, "GigaChat4GatedDeltaNet"),
            (.linearGatingType, "gated_rmsnorm_sigmoid"),
        ]
        for (key, want) in fixed {
            if let got = try c.decodeIfPresent(String.self, forKey: key), got != want {
                throw bad("\(key.rawValue)=\(got) is not supported")
            }
        }
        if try c.decodeIfPresent(Bool.self, forKey: .sharedExpertSigmoid) == true {
            throw bad("use_shared_expert_sigmoid is not supported")
        }
        if try c.decodeIfPresent(Bool.self, forKey: .tiedEmbeddings) == true {
            throw bad("tied embeddings are not supported")
        }
        let nGroup = try c.decodeIfPresent(Int.self, forKey: .nGroup) ?? 1
        let topKGroup = try c.decodeIfPresent(Int.self, forKey: .topKGroup) ?? 1
        if nGroup != 1 || topKGroup != 1 {
            throw bad("grouped routing is not supported")
        }
        guard !fullAttentionLayers.isEmpty, linearValueHeads % linearKeyHeads == 0,
            expertsPerToken > 0, expertsPerToken <= expertCount
        else { throw bad("invalid configuration") }
    }

    var attentionScale: Float {
        var scale = pow(Float(qkNopeHeadDim + qkRopeHeadDim), -0.5)
        if let rs = ropeScaling, let all = rs["mscale_all_dim"]?.asFloat(), all != 0,
            let factor = rs["factor"]?.asFloat(), factor > 1
        {
            let m = 0.1 * all * log(factor) + 1
            scale *= m * m
        }
        return scale
    }

    func isLinear(_ layer: Int) -> Bool { !fullAttentionLayers.contains(layer) }
}

/// `x` through SwiGLU with both halves clamped, as the reference writes it.
private func clampedSwiGLU(gate: MLXArray, up: MLXArray, limit: Float) -> MLXArray {
    guard limit > 0 else { return silu(gate) * up }
    return silu(minimum(gate, MLXArray(limit, dtype: gate.dtype)))
        * clip(up, min: MLXArray(-limit, dtype: up.dtype), max: MLXArray(limit, dtype: up.dtype))
}

/// RMSNorm times `gatingWeight` * sigmoid of a rank-16 gate computed from the
/// normed value.
private final class GigaChat4GatedNorm: Module {
    let eps: Float
    let gatingWeight: Float
    @ParameterInfo(key: "weight") var weight: MLXArray
    @ModuleInfo(key: "gate_up_projection") var gateUp: Linear
    @ModuleInfo(key: "gate_down_projection") var gateDown: Linear

    init(_ dims: Int, eps: Float, gatingWeight: Float, rank: Int = 16) {
        self.eps = eps
        self.gatingWeight = gatingWeight
        _weight.wrappedValue = MLXArray.ones([dims])
        _gateUp.wrappedValue = Linear(dims, rank, bias: false)
        _gateDown.wrappedValue = Linear(rank, dims, bias: false)
    }

    func callAsFunction(_ x: MLXArray) -> MLXArray {
        let h = MLXFast.rmsNorm(x, weight: weight, eps: eps)
        var g = silu(gateUp(h).asType(.float32)).asType(h.dtype)
        g = sigmoid(gateDown(g).asType(.float32)).asType(h.dtype)
        return h * MLXArray(gatingWeight, dtype: h.dtype) * g
    }
}

/// A Linear per head: weight [heads, out, in]. `transpose: false` multiplies
/// by the weight as stored ([in → out] read the other way), which is how the
/// latent becomes keys.
private class GigaChat4MultiLinear: Module, Quantizable {
    @ParameterInfo(key: "weight") var weight: MLXArray

    init(weight: MLXArray) {
        _weight.wrappedValue = weight
    }

    convenience init(inputDims: Int, outputDims: Int, heads: Int) {
        self.init(weight: MLXArray.zeros([heads, outputDims, inputDims]))
    }

    func callAsFunction(_ x: MLXArray, transpose: Bool = true) -> MLXArray {
        transpose ? x.matmul(weight.swappedAxes(-1, -2)) : x.matmul(weight)
    }

    func toQuantized(groupSize: Int, bits: Int, mode: QuantizationMode) -> Module {
        GigaChat4QuantizedMultiLinear(weight: weight, groupSize: groupSize, bits: bits, mode: mode)
    }
}

private final class GigaChat4QuantizedMultiLinear: GigaChat4MultiLinear, Quantized {
    let groupSize: Int
    let bits: Int
    let mode: QuantizationMode
    @ParameterInfo(key: "scales") var scales: MLXArray
    @ParameterInfo(key: "biases") var biases: MLXArray?

    init(weight: MLXArray, groupSize: Int, bits: Int, mode: QuantizationMode) {
        self.groupSize = groupSize
        self.bits = bits
        self.mode = mode
        let (w, s, b) = MLX.quantized(weight, groupSize: groupSize, bits: bits, mode: mode)
        _scales.wrappedValue = s
        _biases.wrappedValue = b
        super.init(weight: w)
        self.freeze()
    }

    override func callAsFunction(_ x: MLXArray, transpose: Bool = true) -> MLXArray {
        quantizedMM(
            x, weight, scales: scales, biases: biases, transpose: transpose,
            groupSize: groupSize, bits: bits, mode: mode)
    }
}

private final class GigaChat4MLP: Module {
    let limit: Float
    @ModuleInfo(key: "gate_proj") var gateProj: Linear
    @ModuleInfo(key: "up_proj") var upProj: Linear
    @ModuleInfo(key: "down_proj") var downProj: Linear

    init(_ c: GigaChat4Configuration, hidden: Int) {
        limit = c.swigluLimit
        _gateProj.wrappedValue = Linear(c.hiddenSize, hidden, bias: false)
        _upProj.wrappedValue = Linear(c.hiddenSize, hidden, bias: false)
        _downProj.wrappedValue = Linear(hidden, c.hiddenSize, bias: false)
    }

    func callAsFunction(_ x: MLXArray) -> MLXArray {
        downProj(clampedSwiGLU(gate: gateProj(x), up: upProj(x), limit: limit))
    }
}

/// The experts' gate, up and down projections, gathered per route — SwitchGLU
/// with both halves of the SwiGLU clamped.
private final class GigaChat4SwitchGLU: Module {
    let limit: Float
    @ModuleInfo(key: "gate_proj") var gateProj: SwitchLinear
    @ModuleInfo(key: "up_proj") var upProj: SwitchLinear
    @ModuleInfo(key: "down_proj") var downProj: SwitchLinear

    init(_ c: GigaChat4Configuration) {
        limit = c.swigluLimit
        _gateProj.wrappedValue = SwitchLinear(
            inputDims: c.hiddenSize, outputDims: c.moeIntermediateSize, numExperts: c.expertCount,
            bias: false)
        _upProj.wrappedValue = SwitchLinear(
            inputDims: c.hiddenSize, outputDims: c.moeIntermediateSize, numExperts: c.expertCount,
            bias: false)
        _downProj.wrappedValue = SwitchLinear(
            inputDims: c.moeIntermediateSize, outputDims: c.hiddenSize, numExperts: c.expertCount,
            bias: false)
    }

    func callAsFunction(_ x: MLXArray, _ indices: MLXArray) -> MLXArray {
        var x = expandedDimensions(x, axes: [-2, -3])
        let sort = indices.size >= (upProj is QuantizedSwitchLinear ? 16 : 64)
        var idx = indices
        var inverse = MLXArray()
        if sort {
            (x, idx, inverse) = gatherSort(x: x, indices: indices)
        }
        let up = upProj(x, idx, sortedIndices: sort)
        let gate = gateProj(x, idx, sortedIndices: sort)
        var out = downProj(clampedSwiGLU(gate: gate, up: up, limit: limit), idx, sortedIndices: sort)
        if sort {
            out = scatterUnsort(x: out, invOrder: inverse, shape: indices.shape)
        }
        return squeezed(out, axis: -2)
    }
}

private final class GigaChat4MoE: Module {
    let topK: Int
    let normTopK: Bool
    let scaling: Float
    @ModuleInfo(key: "gate") var gate: GigaChat4Router
    @ModuleInfo(key: "switch_mlp") var switchMLP: GigaChat4SwitchGLU
    @ModuleInfo(key: "shared_experts") var sharedExperts: GigaChat4MLP

    init(_ c: GigaChat4Configuration) {
        topK = c.expertsPerToken
        normTopK = c.normTopKProb
        scaling = c.routedScalingFactor
        _gate.wrappedValue = GigaChat4Router(c)
        _switchMLP.wrappedValue = GigaChat4SwitchGLU(c)
        _sharedExperts.wrappedValue = GigaChat4MLP(c, hidden: c.moeIntermediateSize * c.sharedExpertCount)
    }

    func callAsFunction(_ x: MLXArray) -> MLXArray {
        // Routed in float32: sigmoid scores, the top k by score plus the
        // correction bias, weighed by the scores, renormalised and scaled.
        let gates = x.asType(.float32).matmul(gate.weight.asType(.float32).transposed())
        let scores = sigmoid(gates)
        let biased = scores + gate.bias.asType(.float32)
        let inds = stopGradient(argPartition(-biased, kth: topK - 1, axis: -1)[.ellipsis, ..<topK])
        var w = takeAlong(scores, inds, axis: -1)
        if normTopK {
            w = w / (w.sum(axis: -1, keepDims: true) + 1e-20)
        }
        w = w * scaling
        let y = switchMLP(x, inds)
        let routed = (y.asType(.float32) * w[.ellipsis, .newAxis]).sum(axis: -2).asType(x.dtype)
        return routed + sharedExperts(x)
    }
}

private final class GigaChat4Router: Module {
    @ParameterInfo(key: "weight") var weight: MLXArray
    @ParameterInfo(key: "e_score_correction_bias") var bias: MLXArray

    init(_ c: GigaChat4Configuration) {
        _weight.wrappedValue = MLXArray.zeros([c.expertCount, c.hiddenSize])
        _bias.wrappedValue = MLXArray.zeros([c.expertCount])
    }
}

/// The Gated DeltaNet output norm: a per-head RMSNorm, times sigmoid(z),
/// times the gate scale — in float32.
private final class GigaChat4DeltaOutNorm: Module {
    let eps: Float
    let scale: Float
    @ParameterInfo(key: "weight") var weight: MLXArray

    init(_ dims: Int, eps: Float, scale: Float) {
        self.eps = eps
        self.scale = scale
        _weight.wrappedValue = MLXArray.ones([dims])
    }

    func callAsFunction(_ x: MLXArray, gate: MLXArray) -> MLXArray {
        var y = MLXFast.rmsNorm(x.asType(.float32), weight: weight.asType(.float32), eps: eps)
        y = (y * sigmoid(gate.asType(.float32))).asType(x.dtype)
        return scale != 1 ? y * MLXArray(scale, dtype: y.dtype) : y
    }
}

private final class GigaChat4DeltaNet: Module {
    let nk: Int
    let dk: Int
    let nv: Int
    let dv: Int
    let keyDim: Int
    let valueDim: Int
    let convKernel: Int
    let convDim: Int
    @ModuleInfo(key: "conv1d") var conv1d: Conv1d
    @ModuleInfo(key: "in_proj_qkvz") var inProjQKVZ: Linear
    @ModuleInfo(key: "in_proj_ba") var inProjBA: Linear
    @ParameterInfo(key: "dt_bias") var dtBias: MLXArray
    @ParameterInfo(key: "A_log") var aLog: MLXArray
    @ModuleInfo(key: "norm") var norm: GigaChat4DeltaOutNorm
    @ModuleInfo(key: "out_proj") var outProj: Linear

    init(_ c: GigaChat4Configuration) {
        nk = c.linearKeyHeads
        dk = c.linearKeyHeadDim
        nv = c.linearValueHeads
        dv = c.linearValueHeadDim
        keyDim = nk * dk
        valueDim = nv * dv
        convKernel = c.linearConvKernel
        convDim = keyDim * 2 + valueDim
        _conv1d.wrappedValue = Conv1d(
            inputChannels: convDim, outputChannels: convDim, kernelSize: convKernel, stride: 1,
            padding: 0, dilation: 1, groups: convDim, bias: false)
        _inProjQKVZ.wrappedValue = Linear(c.hiddenSize, keyDim * 2 + valueDim * 2, bias: false)
        _inProjBA.wrappedValue = Linear(c.hiddenSize, nv * 2, bias: false)
        _dtBias.wrappedValue = MLXArray.ones([nv])
        _aLog.wrappedValue = MLXArray.zeros([nv])
        _norm.wrappedValue = GigaChat4DeltaOutNorm(dv, eps: c.linearOutNormEpsilon, scale: c.linearGateScale)
        _outProj.wrappedValue = Linear(valueDim, c.hiddenSize, bias: false)
    }

    func callAsFunction(_ inputs: MLXArray, mask: MLXArray?, cache: MambaCache?) -> MLXArray {
        let (b, s) = (inputs.dim(0), inputs.dim(1))
        let perK = nv / nk
        // Grouped by key head: q, k, then the value heads and their gates.
        let qkvz = inProjQKVZ(inputs).reshaped(b, s, nk, -1)
        let ba = inProjBA(inputs).reshaped(b, s, nk, -1)
        let parts = split(qkvz, indices: [dk, 2 * dk, 2 * dk + perK * dv], axis: -1)
        let z = parts[3].reshaped(b, s, nv, dv)
        let baParts = split(ba, indices: [perK], axis: -1)
        let beta = baParts[0].reshaped(b, s, nv)
        let a = baParts[1].reshaped(b, s, nv)

        var mixed = concatenated(
            [parts[0].reshaped(b, s, -1), parts[1].reshaped(b, s, -1), parts[2].reshaped(b, s, -1)],
            axis: -1)
        if let mask {
            mixed = which(expandedDimensions(mask, axis: -1), mixed, MLXArray.zeros(like: mixed))
        }
        let convState =
            cache?[0] ?? MLXArray.zeros([b, convKernel - 1, convDim], dtype: inputs.dtype)
        let convInput = concatenated([convState, mixed], axis: 1)
        if let cache {
            cache[0] = contiguous(convInput[0..., (1 - convKernel)..., 0...])
        }
        let convOut = silu(conv1d(convInput))
        let qkv = split(convOut, indices: [keyDim, 2 * keyDim], axis: -1)
        var q = qkv[0].reshaped(b, s, nk, dk)
        var k = qkv[1].reshaped(b, s, nk, dk)
        let v = qkv[2].reshaped(b, s, nv, dv)

        // mlx-lm's normalize_qk: an L2 norm with 1e-6 on the sum of squares
        // (rmsNorm takes it on the mean), queries scaled by dk^-1.
        let invScale = pow(Float(dk), -0.5)
        let qkEps = 1e-6 / Float(dk)
        q = MLXArray(invScale * invScale).asType(q.dtype) * MLXFast.rmsNorm(q, weight: MLXArray.mlxNone, eps: qkEps)
        k = MLXArray(invScale).asType(k.dtype) * MLXFast.rmsNorm(k, weight: MLXArray.mlxNone, eps: qkEps)

        // The reference computes softplus(a + dt_bias) in float32.
        let (out, state) = gatedDeltaUpdate(
            q: q, k: k, v: v, a: a.asType(.float32), b: beta, aLog: aLog,
            dtBias: dtBias.asType(.float32), state: cache?[1], mask: mask, useKernel: !training)
        if let cache {
            cache[1] = state
            cache.advance(s)
        }
        return outProj(norm(out, gate: z).reshaped(b, s, -1))
    }
}

/// DSA's lightning indexer: nil while the context holds at most `topK` keys,
/// the `topK` positions each query keeps beyond that.
private final class GigaChat4Indexer: Module {
    let heads: Int
    let headDim: Int
    let topK: Int
    let rope: RoPELayer
    @ModuleInfo(key: "wq_b") var wqB: Linear
    @ModuleInfo(key: "wk") var wk: Linear
    @ModuleInfo(key: "k_norm") var kNorm: RMSNorm
    @ModuleInfo(key: "weights_proj") var weightsProj: Linear

    init(_ c: GigaChat4Configuration) {
        heads = c.indexHeads
        headDim = c.indexHeadDim
        topK = c.indexTopK
        _wqB.wrappedValue = Linear(c.qLoraRank, heads * headDim, bias: false)
        _wk.wrappedValue = Linear(c.hiddenSize, headDim, bias: false)
        _kNorm.wrappedValue = RMSNorm(dimensions: headDim, eps: 1e-6)
        _weightsProj.wrappedValue = Linear(c.hiddenSize, heads, bias: false)
        rope = initializeRope(
            dims: c.qkRopeHeadDim, base: c.ropeTheta, traditional: false,
            scalingConfig: c.ropeScaling, maxPositionEmbeddings: c.maxPositionEmbeddings)
    }

    func callAsFunction(_ x: MLXArray, qr: MLXArray, mask: MLXArray?, cache: KVCache?) -> MLXArray? {
        let (b, s) = (x.dim(0), x.dim(1))
        let offset = cache?.offset ?? 0
        var q = wqB(qr).reshaped(b, s, heads, headDim).swappedAxes(1, 2)
        var k = kNorm(wk(x)).reshaped(b, 1, s, headDim)
        q = rope(q, offset: offset)
        k = rope(k, offset: offset)
        if let cache {
            // Only the keys are read back; the value slot holds a sliver.
            (k, _) = cache.update(keys: k, values: k[.ellipsis, ..<1])
        }
        if k.dim(2) <= topK { return nil }
        // The reference's order: head weights scaled by heads^-0.5 in the
        // projection dtype, float32 relu scores summed over heads, then
        // headDim^-0.5; 256 queries at a time bound the intermediate.
        let w = (weightsProj(x) * MLXArray(pow(Float(heads), -0.5), dtype: x.dtype))
            .asType(.float32).swappedAxes(-1, -2)[.ellipsis, .newAxis]
        var blocks: [MLXArray] = []
        var q0 = 0
        while q0 < s {
            let q1 = min(q0 + 256, s)
            let sc = maximum(q[0..., 0..., q0 ..< q1, 0...].matmul(k.swappedAxes(-1, -2)), 0)
                .asType(.float32)
            blocks.append(
                (sc * w[0..., 0..., q0 ..< q1, 0...]).sum(axis: 1, keepDims: true)
                    * MLXArray(pow(Float(headDim), -0.5)))
            q0 = q1
        }
        var scores = blocks.count == 1 ? blocks[0] : concatenated(blocks, axis: 2)
        if let mask {
            scores = which(mask, scores, MLXArray(-Float.infinity))
        }
        return argPartition(scores, kth: -topK, axis: -1)[.ellipsis, (-topK)...]
    }
}

private final class GigaChat4Attention: Module {
    let heads: Int
    let nope: Int
    let ropeDim: Int
    let latent: Int
    let vDim: Int
    let qHead: Int
    let scale: Float
    let alphaQ: Float
    let alphaKV: Float
    let gated: Bool
    let rope: RoPELayer
    @ModuleInfo(key: "q_a_proj") var qAProj: Linear
    @ModuleInfo(key: "q_a_layernorm") var qANorm: GigaChat4GatedNorm
    @ModuleInfo(key: "q_b_proj") var qBProj: Linear
    @ModuleInfo(key: "kv_a_proj_with_mqa") var kvAProj: Linear
    @ModuleInfo(key: "kv_a_layernorm") var kvANorm: GigaChat4GatedNorm
    @ModuleInfo(key: "embed_q") var embedQ: GigaChat4MultiLinear
    @ModuleInfo(key: "unembed_out") var unembedOut: GigaChat4MultiLinear
    @ModuleInfo(key: "o_proj") var oProj: Linear
    @ModuleInfo(key: "gate_proj") var gateProj: Linear?
    @ModuleInfo(key: "indexer") var indexer: GigaChat4Indexer?

    init(_ c: GigaChat4Configuration, layer: Int) {
        heads = c.headCount
        nope = c.qkNopeHeadDim
        ropeDim = c.qkRopeHeadDim
        latent = c.kvLoraRank
        vDim = c.vHeadDim
        qHead = c.qkNopeHeadDim + c.qkRopeHeadDim
        scale = c.attentionScale
        alphaQ = c.mlaScaling ? sqrt(Float(c.hiddenSize) / Float(c.qLoraRank)) : 1
        alphaKV = c.mlaScaling ? sqrt(Float(c.hiddenSize) / Float(c.kvLoraRank)) : 1
        gated = c.gatedAttention
        _qAProj.wrappedValue = Linear(c.hiddenSize, c.qLoraRank, bias: c.attentionBias)
        _qANorm.wrappedValue = GigaChat4GatedNorm(c.qLoraRank, eps: c.normEpsilon, gatingWeight: c.gatingWeight)
        _qBProj.wrappedValue = Linear(c.qLoraRank, heads * qHead, bias: false)
        _kvAProj.wrappedValue = Linear(c.hiddenSize, latent + ropeDim, bias: c.attentionBias)
        _kvANorm.wrappedValue = GigaChat4GatedNorm(latent, eps: c.normEpsilon, gatingWeight: c.gatingWeight)
        _embedQ.wrappedValue = GigaChat4MultiLinear(inputDims: nope, outputDims: latent, heads: heads)
        _unembedOut.wrappedValue = GigaChat4MultiLinear(inputDims: latent, outputDims: vDim, heads: heads)
        _oProj.wrappedValue = Linear(heads * vDim, c.hiddenSize, bias: c.attentionBias)
        if gated {
            _gateProj.wrappedValue = Linear(c.hiddenSize, heads * vDim, bias: false)
        }
        if c.indexTopK > 0 && !c.denseAttentionLayers.contains(layer) {
            _indexer.wrappedValue = GigaChat4Indexer(c)
        }
        rope = initializeRope(
            dims: ropeDim, base: c.ropeTheta, traditional: c.ropeInterleave,
            scalingConfig: c.ropeScaling, maxPositionEmbeddings: c.maxPositionEmbeddings)
    }

    func callAsFunction(_ x: MLXArray, mask: MLXArray?, cache: CacheList?) -> MLXArray {
        let (b, l) = (x.dim(0), x.dim(1))
        let qr = qANorm(qAProj(x)) * MLXArray(alphaQ, dtype: x.dtype)
        let q = qBProj(qr).reshaped(b, l, heads, qHead).transposed(0, 2, 1, 3)
        let qParts = split(q, indices: [nope], axis: -1)
        var qNope = qParts[0]
        var qPe = qParts[1]
        let ckv = split(kvAProj(x), indices: [latent], axis: -1)
        var kPe = ckv[1].reshaped(b, l, 1, ropeDim).transposed(0, 2, 1, 3)
        var kvLatent = kvANorm(ckv[0]) * MLXArray(alphaKV, dtype: x.dtype)
        let offset = cache?[0].offset ?? 0
        qPe = rope(qPe, offset: offset)
        kPe = rope(kPe, offset: offset)
        kvLatent = expandedDimensions(kvLatent, axis: 1)
        if let cache {
            (kvLatent, kPe) = cache[0].update(keys: kvLatent, values: kPe)
        }
        var mask = mask
        if let indexer, let topK = indexer(x, qr: qr, mask: mask, cache: cache?[1]) {
            let topK = stopGradient(topK)
            if l == 1 {
                let idx = topK[0..., 0..., 0, 0..., .newAxis]
                kvLatent = takeAlong(
                    kvLatent, broadcast(idx, to: Array(idx.shape.dropLast()) + [kvLatent.dim(-1)]), axis: 2)
                kPe = takeAlong(kPe, broadcast(idx, to: Array(idx.shape.dropLast()) + [kPe.dim(-1)]), axis: 2)
                if let m = mask { mask = takeAlong(m, topK, axis: -1) }
            } else {
                var shape = topK.shape
                shape[shape.count - 1] = kvLatent.dim(2)
                let sparse = putAlong(
                    MLXArray.zeros(shape, dtype: .bool), topK, values: MLXArray(true), axis: -1)
                mask = mask.map { sparse .&& $0 } ?? sparse
            }
        }
        var peScores = (qPe * MLXArray(scale, dtype: qPe.dtype)).matmul(kPe.swappedAxes(-1, -2))
        if let m = mask {
            peScores = which(m, peScores, MLXArray(-Float.greatestFiniteMagnitude).asType(peScores.dtype))
        }
        let k: MLXArray
        let v: MLXArray
        if l == 1 {
            qNope = embedQ(qNope)
            k = kvLatent
            v = kvLatent
        } else {
            k = embedQ(kvLatent, transpose: false)
            v = unembedOut(kvLatent)
        }
        var out = MLXFast.scaledDotProductAttention(
            queries: qNope, keys: k, values: v, scale: scale, mask: .array(peScores))
        if l == 1 {
            out = unembedOut(out)
        }
        out = out.transposed(0, 2, 1, 3).reshaped(b, l, -1)
        if let gateProj {
            out = (out.asType(.float32) * sigmoid(gateProj(x).asType(.float32))).asType(out.dtype)
        }
        return oProj(out)
    }
}

private final class GigaChat4Layer: Module {
    let linear: Bool
    @ModuleInfo(key: "self_attn") var mixer: Module
    @ModuleInfo(key: "mlp") var mlp: Module
    @ModuleInfo(key: "input_layernorm") var inputNorm: GigaChat4GatedNorm
    @ModuleInfo(key: "post_self_attn_layernorm") var postMixerNorm: GigaChat4GatedNorm
    @ModuleInfo(key: "post_attention_layernorm") var preMLPNorm: GigaChat4GatedNorm
    @ModuleInfo(key: "post_feedforward_layernorm") var postMLPNorm: GigaChat4GatedNorm

    init(_ c: GigaChat4Configuration, layer: Int) {
        linear = c.isLinear(layer)
        _mixer.wrappedValue = linear ? GigaChat4DeltaNet(c) : GigaChat4Attention(c, layer: layer)
        _mlp.wrappedValue =
            layer >= c.firstDenseLayers ? GigaChat4MoE(c) : GigaChat4MLP(c, hidden: c.intermediateSize)
        let (e, g) = (c.normEpsilon, c.gatingWeight)
        _inputNorm.wrappedValue = GigaChat4GatedNorm(c.hiddenSize, eps: e, gatingWeight: g)
        _postMixerNorm.wrappedValue = GigaChat4GatedNorm(c.hiddenSize, eps: e, gatingWeight: g)
        _preMLPNorm.wrappedValue = GigaChat4GatedNorm(c.hiddenSize, eps: e, gatingWeight: g)
        _postMLPNorm.wrappedValue = GigaChat4GatedNorm(c.hiddenSize, eps: e, gatingWeight: g)
    }

    func callAsFunction(_ x: MLXArray, linearMask: MLXArray?, attnMask: MLXArray?, cache: KVCache?)
        -> MLXArray
    {
        let n = inputNorm(x)
        let mixed: MLXArray
        if let delta = mixer as? GigaChat4DeltaNet {
            mixed = delta(n, mask: linearMask, cache: cache as? MambaCache)
        } else {
            mixed = (mixer as! GigaChat4Attention)(n, mask: attnMask, cache: cache as? CacheList)
        }
        let h = x + postMixerNorm(mixed)
        let m = preMLPNorm(h)
        let f: MLXArray
        if let moe = mlp as? GigaChat4MoE {
            f = moe(m)
        } else {
            f = (mlp as! GigaChat4MLP)(m)
        }
        return h + postMLPNorm(f)
    }
}

private final class GigaChat4Inner: Module {
    let config: GigaChat4Configuration
    let firstLinear: Int?
    let firstAttention: Int?
    @ModuleInfo(key: "embed_tokens") var embedTokens: Embedding
    @ModuleInfo var layers: [GigaChat4Layer]
    @ModuleInfo var norm: GigaChat4GatedNorm

    init(_ c: GigaChat4Configuration) {
        config = c
        firstLinear = (0 ..< c.layerCount).first { c.isLinear($0) }
        firstAttention = (0 ..< c.layerCount).first { !c.isLinear($0) }
        _embedTokens.wrappedValue = Embedding(embeddingCount: c.vocabularySize, dimensions: c.hiddenSize)
        layers = (0 ..< c.layerCount).map { GigaChat4Layer(c, layer: $0) }
        norm = GigaChat4GatedNorm(c.hiddenSize, eps: c.normEpsilon, gatingWeight: c.gatingWeight)
    }

    func callAsFunction(_ tokens: MLXArray, cache: [KVCache]?) -> MLXArray {
        var h = embedTokens(tokens)
        let n = h.dim(1)
        // The latent attention takes its causal mask as an array: the rotary
        // part of the scores rides into attention as the additive mask.
        var attnMask: MLXArray? = nil
        if n > 1 {
            let offset = firstAttention.flatMap { (cache?[$0] as? CacheList)?[0].offset } ?? 0
            attnMask = createCausalMask(n: n, offset: offset)
        }
        let linearMask = firstLinear.flatMap { createSSMMask(h: h, cache: cache?[$0] as? MambaCache) }
        for (i, layer) in layers.enumerated() {
            h = layer(h, linearMask: linearMask, attnMask: attnMask, cache: cache?[i])
        }
        return norm(h)
    }
}

final class GigaChat4Model: Module, LLMModel {
    let config: GigaChat4Configuration
    @ModuleInfo(key: "model") private var model: GigaChat4Inner
    @ModuleInfo(key: "lm_head") private var lmHead: Linear
    var vocabularySize: Int { config.vocabularySize }
    var loraLayers: [Module] { model.layers }

    init(_ c: GigaChat4Configuration) {
        config = c
        _model.wrappedValue = GigaChat4Inner(c)
        _lmHead.wrappedValue = Linear(c.hiddenSize, c.vocabularySize, bias: false)
    }

    func callAsFunction(_ inputs: MLXArray, cache: [KVCache]?) -> MLXArray {
        var out = lmHead(model(inputs, cache: cache))
        if config.logitSoftcap > 0 {
            let cap = config.logitSoftcap
            out = tanh(out.asType(.float32) / cap) * cap
        }
        return out
    }

    func prepareCheckpoint(_ checkpoint: ModelCheckpoint) throws -> ModelCheckpoint {
        var checkpoint = checkpoint
        var weights = checkpoint.weights
        let n = config.layerCount
        // The MTP layer (model.layers.<n>), the DFlash drafter and rotary
        // buffers are not this model's.
        for key in Array(weights.keys) {
            let parts = key.split(separator: ".")
            if key.hasPrefix("dflash") || key.contains("rotary_emb")
                || (parts.count > 2 && parts[1] == "layers" && (Int(parts[2]) ?? 0) >= n)
            {
                weights[key] = nil
            }
        }
        for l in 0 ..< n {
            let pre = "model.layers.\(l)"
            // Experts one by one, stacked into the switch.
            for m in ["gate_proj", "down_proj", "up_proj"] {
                for s in ["weight", "scales", "biases"] where weights["\(pre).mlp.experts.0.\(m).\(s)"] != nil {
                    let parts = try (0 ..< config.expertCount).map { e -> MLXArray in
                        guard let w = weights.removeValue(forKey: "\(pre).mlp.experts.\(e).\(m).\(s)") else {
                            throw ModelFactoryError.unsupportedModelType("gigachat4: expert \(e) missing")
                        }
                        return w
                    }
                    weights["\(pre).mlp.switch_mlp.\(m).\(s)"] = stacked(parts)
                }
            }
            // kv_b_proj whole: split into the per-head key and value maps,
            // dequantized — computing exactly what the stored projection does.
            let a = "\(pre).self_attn"
            if var v = weights.removeValue(forKey: "\(a).kv_b_proj.weight") {
                if let scales = weights.removeValue(forKey: "\(a).kv_b_proj.scales") {
                    let biases = weights.removeValue(forKey: "\(a).kv_b_proj.biases")
                    let dims = config.kvLoraRank
                    let bits = v.dim(-1) * 32 / dims
                    let groupSize = dims / scales.dim(-1)
                    v = dequantized(v, scales: scales, biases: biases, groupSize: groupSize, bits: bits)
                }
                v = v.reshaped(config.headCount, config.qkNopeHeadDim + config.vHeadDim, -1)
                weights["\(a).embed_q.weight"] = contiguous(
                    v[0..., ..<config.qkNopeHeadDim, 0...].swappedAxes(-1, -2))
                weights["\(a).unembed_out.weight"] = contiguous(v[0..., config.qkNopeHeadDim..., 0...])
            }
            let ck = "\(a).conv1d.weight"
            if let w = weights[ck], w.dim(-1) != 1 {
                weights[ck] = w.movedAxis(source: 2, destination: 1)
            }
        }
        checkpoint.weights = weights
        return checkpoint
    }

    func newCache(parameters: GenerateParameters? = nil) throws -> [KVCache] {
        (0 ..< config.layerCount).map {
            config.isLinear($0) ? MambaCache() : CacheList(KVCacheSimple(), KVCacheSimple())
        }
    }
}

/// Teach the sidecar's factory about GigaChat 4. Idempotent.
public enum GigaChat4Registration {
    public static func register() async {
        await LLMTypeRegistry.shared.registerModelType(
            "gigachat4",
            creator: { data in
                GigaChat4Model(try JSONDecoder().decode(GigaChat4Configuration.self, from: data))
            })
    }
}
