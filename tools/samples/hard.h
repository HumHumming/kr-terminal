#pragma once
UCLASS(Blueprintable, meta = (DisplayName = "Shop {one}"))
class SHOP_API AShop : public AActor, public IOpenable
{
	GENERATED_BODY()
public:
	AShop() : Count(0) { Ready(); }

	UFUNCTION(BlueprintCallable, Category = "Shop",
		meta = (ToolTip = "Opens it"))
	int32 SellItem(int32 Id) const
	{
		return Id + 1;
	}

	UFUNCTION(BlueprintNativeEvent)
	void OnSold(int32 Id);
	virtual void OnSold_Implementation(int32 Id) override final
	{
		Last = Id;
	}
	template<class T> T* FindPart() const { return Cast<T>(Part); }
	operator bool() const
	{
		return Count > 0;
	}
private:
	int32 Count = 0;
};
enum class EShopMood : uint8
{
	Calm,
	Busy
};
struct alignas(16) FTicket final { int32 Id; };
using FTicketList = TArray<
	FTicket>;
typedef void (*FShopCallback)(int32 Id);
