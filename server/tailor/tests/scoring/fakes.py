from pathlib import Path

from resume_ops_api.graph.models import TailorResult
from resume_ops_api.scoring.tailoring import ScoringTailor
from resume_ops_api.services.themes import ThemeService


class FakeOrchestrator:
    def __init__(self):
        self.calls = []

    async def run(self, request, *, theme, output_dir):
        resume = request.resume
        self.calls.append({
            "user_id": resume.get("basics", {}).get("name", ""),
            "theme": theme,
            "model": request.model,
            "api_key": request.api_key,
            "api_base": request.api_base,
        })
        pdf = output_dir / "output.pdf"
        name = resume.get("basics", {}).get("name", "Candidate")
        pdf.write_bytes(b"%PDF-1.4 Tailored Resume for " + name.encode())
        return TailorResult(
            resume=resume,
            theme=theme,
            pdf_path=str(pdf),
            plain_text="ATS Plain Text for " + name,
        )


def fake_scoring_tailor(path: str | Path) -> ScoringTailor:
    theme = "jsonresume-theme-folio"
    return ScoringTailor(FakeOrchestrator(), ThemeService([theme], theme), Path(path))
