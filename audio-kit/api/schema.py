"""Public contract: explicit allowlist at every nesting level."""
import math
import re
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, AfterValidator

REGION_WARNING = '上游返回的区间定位格式无法解析，已省略定位，不影响整体检测结论。'


def check_interval(value):
    if len(value) != 2 or not all(math.isfinite(v) for v in value) or not 0 <= value[0] <= value[1]:
        raise ValueError('Invalid interval')
    return value


Interval = Annotated[list[float], AfterValidator(check_interval)]


def normalize_regions(value):
    """Return (normalized localization, invalid); never guess ambiguous strings."""
    if value is None:
        return None, False
    if isinstance(value, str):
        value = value.strip().lower()
        if value in ('', 'none', 'null'):
            return None, False
        if value == 'all':
            return 'all', False
        match = re.fullmatch(r'(\d+(?:\.\d+)?|\.\d+)\s*s?\s*-\s*(\d+(?:\.\d+)?|\.\d+)\s*s?', value)
        if not match:
            return None, True
        value = [float(match[1]), float(match[2])]
    if not isinstance(value, list):
        return None, True
    if len(value) == 2 and all(type(v) in (int, float) for v in value):
        value = [value]
    result = []
    try:
        for pair in value:
            if not isinstance(pair, list) or len(pair) != 2 or any(type(v) not in (int, float) for v in pair):
                return None, True
            result.append(check_interval([float(v) for v in pair]))
    except (ValueError, OverflowError):
        return None, True
    return result, False


class PublicModel(BaseModel):
    model_config = ConfigDict(extra="ignore", strict=True, allow_inf_nan=False)

class Coverage(PublicModel):
    analyzed: float
    total: float

class Speaker(PublicModel):
    id: str
    isFake: bool | None = None
    pFake: float | None = Field(default=None, ge=0, le=1)
    totalSpeech: float | None = None
    segments: list[Interval] | None = None
    fakeRegions: list[Interval] | Literal['all'] | None = None
    spoofMethod: str | None = None
    spoofMethodLabel: str | None = None

class Detection(PublicModel):
    verdict: str
    mode: Literal['single', 'dialogue'] | None = None
    pFake: float | None = Field(default=None, ge=0, le=1)
    durationSec: float | None = None
    spoofMethod: str | None = None
    spoofMethodLabel: str | None = None
    fakeRegion: list[Interval] | Literal['all'] | None = None
    speakers: list[Speaker] | None = None
    coverage: Coverage | None = None
    warnings: list[str] = Field(default_factory=list)

# Warning strings are internal diagnostics: expose a stable notice, never raw text.
def public_result(body, request_id):
    source = dict(body['data'])
    source['warnings'] = ['上游报告分析限制，请结合覆盖范围和逐人结果解读。'] if source.get('warnings') else []
    invalid = False
    if 'fakeRegion' in source:
        source['fakeRegion'], invalid = normalize_regions(source['fakeRegion'])
    if isinstance(source.get('speakers'), list):
        source['speakers'] = [dict(item) if isinstance(item, dict) else item for item in source['speakers']]
        for speaker in source['speakers']:
            if isinstance(speaker, dict) and 'fakeRegions' in speaker:
                speaker['fakeRegions'], bad = normalize_regions(speaker['fakeRegions'])
                invalid |= bad
    if invalid:
        source['warnings'].append(REGION_WARNING)
    # JSON-safe lists survive FastAPI's subsequent Python-mode response validation.
    import json
    data = Detection.model_validate_json(json.dumps(source)).model_dump(mode='json', exclude_none=True)
    return {'data': data, 'requestId': request_id}


class PublicResponse(PublicModel):
    data: Detection
    requestId: str
