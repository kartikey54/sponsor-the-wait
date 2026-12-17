"""Rebuild notebook/sponsor-the-wait.ipynb from ml/pipeline.py (cells split on '# %%')."""
import re, nbformat, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / "ml" / "pipeline.py").read_text()
cells = []
for chunk in re.split(r"^# %%", src, flags=re.M):
    if not chunk.strip():
        continue
    if chunk.startswith(" [markdown]"):
        body = chunk[len(" [markdown]"):].strip("\n")
        cells.append(nbformat.v4.new_markdown_cell("\n".join(l[2:] if l.startswith("# ") else l.lstrip("#") for l in body.splitlines())))
    else:
        cells.append(nbformat.v4.new_code_cell(chunk.strip("\n")))
nb = nbformat.v4.new_notebook(cells=cells, metadata={"kernelspec": {"name": "python3", "display_name": "Python 3", "language": "python"}})
nbformat.write(nb, root / "notebook" / "sponsor-the-wait.ipynb")
