import os
SQL = """
def not_me():
    pass
"""

@cache(size=10)
@retry(
    times=3,
)
def fetch_rows(a,
               b=("x", "(")
):
    """Reads rows.

Column 0 text: def other():
"""
    query = f"""
select *
from t
"""
# a comment at the edge
    return run(query, a)

class Store(Base):
    kind = "store"

    @property
    def total(self):
        def inner(x):
            return x + 1

        return inner(self.n)

    async def load(self, path: str) -> dict[str, int]:
        text = '''
class Fake:
'''
        return {
"a": 1,
        }

def one_line(x): return x
add_one = lambda x: x + 1
LIMITS = {
    "a": 1,
}
if os.name == "nt":
    def native():
        return 1
else:
    def native():
        return 2
