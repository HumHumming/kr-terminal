@extends('layouts.app')
@section('title', 'Lamps')
@php($n = 1)
@section('content')
    <x-card :title="$lamp->name" class="wide">
        <x-slot:footer>
            {{ $lamp->price }}
        </x-slot:footer>
        @if ($lamp->lit)
            <p>It's on {{-- @endif --}}</p>
            @foreach ($lamp->tags as $tag)
                <x-tag :name="$tag" />
            @endforeach
        @else
            <p>Off</p>
        @endif
    </x-card>
@endsection

@push('scripts')
<script>
function glow() {
    return 1;
}
</script>
@endpush
