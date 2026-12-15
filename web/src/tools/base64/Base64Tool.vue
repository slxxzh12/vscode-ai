<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '../../i18n';
import { encodeB64, decodeB64Info, type B64Encoding } from '../../base64';
import { copyText } from '../../clipboard';
import CodeEditor from '../../components/CodeEditor.vue';

// 独立 Base64 工具：上下两栏（上=原文，下=Base64），编码/解码双向。
const plain = ref('');
const encoded = ref('');
const err = ref('');
const encodeStatus = ref<'' | 'ok' | 'fail'>('');
const decodeStatus = ref<'' | 'ok' | 'fail'>('');
const decodeEncoding = ref<B64Encoding | ''>('');
const decodeEncodingLabel = computed(() => String(decodeEncoding.value || '').toUpperCase());

function doEncode() {
  err.value = '';
  decodeStatus.value = '';
  decodeEncoding.value = '';
  encodeStatus.value = '';
  try {
    encoded.value = encodeB64(plain.value);
    encodeStatus.value = 'ok';
  } catch {
    encoded.value = '';
    err.value = t('tools.b64.invalid');
    encodeStatus.value = 'fail';
  }
}
function doDecode() {
  err.value = '';
  encodeStatus.value = '';
  decodeStatus.value = '';
  decodeEncoding.value = '';
  if (!encoded.value.trim()) { plain.value = ''; return; }
  try {
    const r = decodeB64Info(encoded.value);
    plain.value = r.text;
    decodeEncoding.value = r.encoding;
    decodeStatus.value = 'ok';
  } catch {
    plain.value = '';
    err.value = t('tools.b64.invalid');
    decodeStatus.value = 'fail';
  }
}
function copyPlain() { void copyText(plain.value); }
function copyEncoded() { void copyText(encoded.value); }
function clearAll() {
  plain.value = '';
  encoded.value = '';
  err.value = '';
  encodeStatus.value = '';
  decodeStatus.value = '';
  decodeEncoding.value = '';
}
</script>

<template>
  <div class="b64tool">
    <div class="acts">
      <button class="btn primary b64-encode-btn" @click="doEncode">{{ $t('tools.b64.encode') }}</button>
      <button class="btn b64-decode-btn" @click="doDecode">{{ $t('tools.b64.decode') }}</button>
      <span class="sp" />
      <button class="btn" :disabled="!plain" @click="copyPlain">{{ $t('tools.copy') }}</button>
      <button class="btn" :disabled="!encoded" @click="copyEncoded">{{ $t('tools.copy') }}</button>
      <button class="btn" @click="clearAll">{{ $t('tools.clear') }}</button>
    </div>
    <div class="col">
      <div class="lbl">{{ $t('tools.b64.plain') }}</div>
      <CodeEditor v-model="plain" class="area" :placeholder="$t('tools.b64.plain')" />
      <div v-if="decodeStatus" class="b64status b64-decode-status" :class="decodeStatus">
        {{ decodeStatus === 'ok' ? $t('b64.decode_ok_with', { enc: decodeEncodingLabel }) : $t('b64.decode_fail_with', { msg: err }) }}
      </div>
    </div>
    <div class="col">
      <div class="lbl">{{ $t('tools.b64.encoded') }}</div>
      <CodeEditor v-model="encoded" class="area" :placeholder="$t('tools.b64.encoded')" />
      <div v-if="encodeStatus" class="b64status b64-encode-status" :class="encodeStatus">
        {{ encodeStatus === 'ok' ? $t('b64.encode_ok') : $t('b64.encode_fail_with', { msg: err }) }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.b64tool { display: flex; flex-direction: column; height: 100%; min-height: 0; padding: 8px 10px; gap: 8px; box-sizing: border-box; }
.acts { display: flex; gap: 8px; align-items: center; flex: none; }
.btn { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
.btn:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); font-weight: 600; }
.btn:disabled { opacity: .5; cursor: default; }
.sp { flex: 1; }
.col { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 4px; }
.lbl { flex: none; font-size: 11px; font-weight: 600; color: var(--tx2); }
.area { flex: 1; min-height: 0; }
.area :deep(.cm-editor) { height: 100%; }
.b64status { font-size: 12px; flex: none; padding: 2px 6px; border-radius: 4px; }
.b64status.ok { color: #3fb950; background: rgba(63, 185, 80, .12); }
.b64status.fail { color: var(--err); background: rgba(229, 83, 75, .12); }
</style>
