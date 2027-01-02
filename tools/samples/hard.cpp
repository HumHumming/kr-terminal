#include "Hard.h"
#define LOG_TWICE(Text) \
	do { \
		Print(Text); \
		Print(Text); \
	} while (0)

template <typename TItem, int32 Count>
TItem FPicker::Choose(const TItem (&Items)[Count], int32 Index)
{
	return Items[Index % Count];
}

FShelf::FShelf(const FString& InName, int32 InSize)
	: Name(InName)
	, Slots{InSize, 0}
	, Owner{nullptr}
{
	Slots.Reset();
}

FShelf::~FShelf()
{
	Slots.Empty();
}

const char* ShaderText()
{
	static const char* Text = R"glsl(
void main()
{
	color = vec4(1.0);
}}}
)glsl";
	return Text;
}

bool FShelf::operator==(const FShelf& Other) const
{
	return Name == Other.Name;
}

void FShelf::operator()(int32 Value) const { Use(Value); }

auto FShelf::Measure(float Wide, float Deep) const -> TPair<float, float>
{
	const char Open = '{';
	const int Big = 1'000'000;
	return { Wide * Big, Deep + Open };
}

void AShop::OpenDoor(
	float Speed,
	bool bLoud)
{
#if WITH_SOUND
	if (bLoud)
	{
#else
	if (Speed > 1.f)
	{
#endif
		Swing(Speed);
	}
Retry:
	// a lonely } in a comment
	if (!bOpen) goto Retry;
}

static TMap<FName, int32> Prices = {
	{ "Lamp", 10 },
	{ "Desk", 90 },
};

IMPLEMENT_TEST(FShelfTest, "Shop.Shelf")
bool FShelfTest::RunChecks(const FString& Parameters)
{
	auto Near = [this](float A, float B)
	{
		return FMath::Abs(A - B) < 0.1f;
	};
	return Near(1.f, 1.f);
}

int32 CountLeft() { return 3; }
int32 CountRight()
try
{
	return Risky();
}
catch (...)
{
	return 0;
}
namespace Shop { void Hidden(int A) {
	Use(A);
} }
unsigned long long
WideReturn(int A)
{
	return A;
}
