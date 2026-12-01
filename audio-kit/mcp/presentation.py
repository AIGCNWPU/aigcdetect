INTERPRETATION_NOTES = [
    "模型分数未校准，不代表真实概率；未检出不等于确认真人。",
    "可疑区间是模型估计；整体 fake 不证明区间以外也有合成特征，也不证明区间以外是真实的。",
    "仅引用实际返回的伪造手法；没有 speakers 时不能推断说话人数或逐人结论。",
    "speakers[].segments 是说话区间，不是伪造区间；fakeRegions 为空时没有提供逐人伪造定位。",
]

METHOD_LABELS = {
    "speech synthesis": "语音合成", "text to speech synthesis": "文本转语音合成",
    "text-to-speech": "文本转语音合成", "voice conversion": "声音转换",
    "voice cloning": "声音克隆", "speech editing": "语音编辑",
    "audio splicing": "音频拼接",
}


def method_text(data):
    method = data.get("spoofMethodLabel") or data.get("spoofMethod")
    if not isinstance(method, str) or not method.strip():
        return None
    translated = METHOD_LABELS.get(method.strip().lower())
    return f"{translated}（{method}）" if translated else method


def region_text(regions):
    if regions == "all":
        return "整段音频"
    return str(regions)


def summary(data):
    labels = {"fake": "发现疑似伪造语音", "real": "未检出明显伪造线索",
              "both_fake": "多位说话人存在疑似伪造线索",
              "both_real": "各说话人均未检出明显伪造线索",
              "A_fake": "部分说话人存在疑似伪造线索，见逐人结果",
              "B_fake": "部分说话人存在疑似伪造线索，见逐人结果"}
    lines = [labels.get(data.get("verdict"), "检测结论：" + str(data.get("verdict", "无法判断")))]
    if data.get("durationSec") is not None:
        lines.append(f"音频时长：{data['durationSec']} 秒。")
    if data.get("pFake") is not None:
        lines.append(f"模型分数：{data['pFake']}（未校准，不是真假概率）。")
    method = method_text(data)
    if method:
        lines.append(f"模型返回的疑似伪造手法：{method}。")
    for speaker in data.get("speakers") or []:
        state = "疑似伪造" if speaker.get("isFake") is True else "未检出明显伪造" if speaker.get("isFake") is False else "无法判断"
        lines.append(f"说话人 {speaker.get('id', '未知')}：{state}。")
        if speaker.get("pFake") is not None:
            lines.append(f"  该说话人模型分数：{speaker['pFake']}（未校准）。")
        if speaker.get("totalSpeech") is not None:
            lines.append(f"  该说话人语音时长：{speaker['totalSpeech']} 秒。")
        speaker_method = method_text(speaker)
        if speaker_method:
            lines.append(f"  疑似手法：{speaker_method}。")
        if speaker.get("fakeRegions"):
            lines.append(f"  可疑区间（秒，模型估计）：{region_text(speaker['fakeRegions'])}")
    if data.get("fakeRegion"):
        lines.append(f"可疑区间（秒，模型估计）：{region_text(data['fakeRegion'])}")
    if isinstance(data.get("coverage"), dict):
        coverage = data["coverage"]
        if coverage.get("analyzed") is not None and coverage.get("total") is not None:
            lines.append(f"分析覆盖：{coverage['analyzed']} / {coverage['total']} 秒。")
    lines.extend(str(warning) for warning in data.get("warnings") or [])
    lines.append("仅转述实际返回的检测结果；未返回的分人、定位或伪造手法信息不能推断。")
    lines.append("整体 fake 不证明未标注区间也有合成特征；不要扩大可疑区间。")
    return "\n".join(lines)
